// End-to-end test: starts the app on a temporary database and walks through
// the main student, instructor and admin flows.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lms-test-'));
process.env.DATA_DIR = dir;
process.env.SESSION_SECRET = 'test';

const db = require('../src/db');
const app = require('../src/server');
let server, base;

before(async () => {
  process.argv.push('--demo');
  require('../src/seed');
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

class Client {
  constructor() { this.cookie = ''; }
  async req(url, opts = {}) {
    const res = await fetch(base + url, { redirect: 'manual', ...opts, headers: { ...(opts.headers || {}), cookie: this.cookie } });
    const set = res.headers.getSetCookie();
    if (set.length) this.cookie = set.map((c) => c.split(';')[0]).join('; ');
    return res;
  }
  async get(url) { const r = await this.req(url); return { status: r.status, text: await r.text(), location: r.headers.get('location') }; }
  async csrf(url = '/') { const t = (await this.get(url)).text; const m = /name="_csrf" value="([^"]+)"/.exec(t); return m && m[1]; }
  async post(url, data, from) {
    const token = await this.csrf(from);
    const r = await this.req(url, { method: 'POST', body: new URLSearchParams({ _csrf: token, ...data }) });
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
  }
  async upload(url, fields, file, from) {
    const token = await this.csrf(from);
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (file) fd.append(file.field, new Blob([file.content]), file.name);
    const r = await this.req(`${url}?_csrf=${token}`, { method: 'POST', body: fd });
    return { status: r.status, location: r.headers.get('location'), text: await r.text() };
  }
  async login(u, p) {
    const token = await this.csrf('/login');
    const r = await this.req('/login', { method: 'POST', body: new URLSearchParams({ _csrf: token, username: u, password: p }) });
    return r.headers.get('location');
  }
}

const cid = (code) => db.prepare('SELECT id FROM courses WHERE code = ?').get(code).id;

test('login, wrong password and access control', async () => {
  const c = new Client();
  assert.equal((await c.get('/')).location, '/login?next=%2F');
  assert.equal(await c.login('bc260400001', 'wrong'), '/login');
  assert.equal(await c.login('bc260400001', 'student123'), '/');
  const home = await c.get('/');
  assert.match(home.text, /Welcome, Ali Raza/);
  assert.match(home.text, /CS101/);
  assert.match(home.text, /Quiz No. 1/);
  assert.equal((await c.get('/admin')).status, 403);
  // Post without a CSRF token is refused.
  const r = await c.req('/logout', { method: 'POST' });
  assert.equal(r.status, 403);
});

test('student is blocked from a course they are not enrolled in', async () => {
  db.prepare("INSERT INTO courses (code, title) VALUES ('MTH101', 'Calculus')").run();
  const c = new Client();
  await c.login('bc260400002', 'student123');
  assert.equal((await c.get(`/courses/${cid('MTH101')}`)).status, 404);
});

test('lessons record progress', async () => {
  const c = new Client();
  await c.login('bc260400003', 'student123');
  const id = cid('CS101');
  const list = await c.get(`/courses/${id}/lessons`);
  const lid = /lessons\/(\d+)"/.exec(list.text)[1];
  const page = await c.get(`/courses/${id}/lessons/${lid}`);
  assert.match(page.text, /youtube-nocookie\.com\/embed\/O5nskjZ_GoI/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM lesson_views WHERE user_id = (SELECT id FROM users WHERE username = ?)').get('bc260400003').n, 1);
});

test('assignment: instructor creates with file, student submits, instructor grades', async () => {
  const t = new Client();
  await t.login('dr.ahmed', 'teacher123');
  const id = cid('CS201');
  const pad = (d) => new Date(Date.now() + d * 86400e3 + 5 * 3600e3).toISOString().slice(0, 16);
  const made = await t.upload(`/courses/${id}/assignments`, { title: 'Assignment No. 2', instructions: 'Do it', total_marks: '10', opens_at: pad(-1), due_at: pad(2) },
    { field: 'file', name: 'a2.pdf', content: '%PDF-1.4 test' }, `/courses/${id}/assignments/new`);
  assert.equal(made.status, 302, made.text);
  const aid = made.location.split('/').pop();

  const s = new Client();
  await s.login('bc260400004', 'student123');
  const dl = await s.get(`/files/assignment/${aid}`);
  assert.equal(dl.status, 200);
  assert.equal(dl.text, '%PDF-1.4 test');
  const bad = await s.upload(`/courses/${id}/assignments/${aid}/submit`, {}, { field: 'file', name: 'x.exe', content: 'MZ' }, `/courses/${id}/assignments/${aid}`);
  assert.equal(bad.status, 400);
  const sub = await s.upload(`/courses/${id}/assignments/${aid}/submit`, {}, { field: 'file', name: 'answer.cpp', content: 'int main(){}' }, `/courses/${id}/assignments/${aid}`);
  assert.equal(sub.status, 302);
  const subId = db.prepare('SELECT id FROM assignment_submissions WHERE assignment_id = ?').get(aid).id;

  // Another student cannot download it.
  const other = new Client();
  await other.login('bc260400005', 'student123');
  assert.equal((await other.get(`/files/submission/${subId}`)).status, 404);

  assert.equal((await t.get(`/files/submission/${subId}`)).text, 'int main(){}');
  const g = await t.post(`/courses/${id}/assignments/${aid}/grade/${subId}`, { marks: '8.5', feedback: 'Good work' }, `/courses/${id}/assignments/${aid}`);
  assert.equal(g.status, 302);
  const gb = await s.get(`/courses/${id}/gradebook`);
  assert.match(gb.text, /8\.5/);
  assert.match(gb.text, /Good work/);
  // Student cannot grade.
  assert.equal((await s.post(`/courses/${id}/assignments/${aid}/grade/${subId}`, { marks: '10' }, `/courses/${id}`)).status, 403);
});

test('quiz: timed attempt, autosave, scoring and hidden answers', async () => {
  const s = new Client();
  await s.login('bc260400001', 'student123');
  const id = cid('CS101');
  const qid = db.prepare('SELECT id FROM quizzes WHERE course_id = ?').get(id).id;
  assert.equal((await s.post(`/courses/${id}/quizzes/${qid}/start`, {}, `/courses/${id}/quizzes/${qid}`)).status, 302);
  const page = await s.get(`/courses/${id}/quizzes/${qid}/attempt`);
  assert.match(page.text, /Which part of the computer/);
  assert.doesNotMatch(page.text, /correct_index|class="correct"/);
  const qs = db.prepare('SELECT id, correct_index FROM quiz_questions WHERE quiz_id = ? ORDER BY id').all(qid);
  const saved = await s.post(`/courses/${id}/quizzes/${qid}/save`, { [`q_${qs[0].id}`]: String(qs[0].correct_index) }, `/courses/${id}/quizzes/${qid}`);
  assert.equal(saved.status, 200);
  const answers = { [`q_${qs[0].id}`]: String(qs[0].correct_index), [`q_${qs[1].id}`]: String(qs[1].correct_index), [`q_${qs[2].id}`]: '0' };
  await s.post(`/courses/${id}/quizzes/${qid}/submit`, answers, `/courses/${id}/quizzes/${qid}`);
  const t = db.prepare('SELECT * FROM quiz_attempts WHERE quiz_id = ?').get(qid);
  assert.equal(t.score, 2);
  // Result is hidden until the quiz closes, and a second attempt is not possible.
  const after1 = await s.get(`/courses/${id}/quizzes/${qid}`);
  assert.match(after1.text, /result will be shown after the quiz closes/);
  await s.post(`/courses/${id}/quizzes/${qid}/start`, {}, `/courses/${id}/quizzes/${qid}`);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM quiz_attempts WHERE quiz_id = ?').get(qid).n, 1);
  // Once closed, the review shows.
  db.prepare('UPDATE quizzes SET due_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), qid);
  const review = await s.get(`/courses/${id}/quizzes/${qid}`);
  assert.match(review.text, /Your score: <b>2 \/ 3<\/b>/);
});

test('quiz attempt that ran out of time is closed with saved answers', async () => {
  const id = cid('CS101');
  const qid = db.prepare("INSERT INTO quizzes (course_id, title, duration_minutes, opens_at, due_at) VALUES (?, 'Quiz 2', 5, ?, ?)").run(id, new Date(Date.now() - 3600e3).toISOString(), new Date(Date.now() + 3600e3).toISOString()).lastInsertRowid;
  const q = db.prepare("INSERT INTO quiz_questions (quiz_id, question, options, correct_index, marks) VALUES (?, 'x', '[\"a\",\"b\"]', 1, 2)").run(qid).lastInsertRowid;
  const sid = db.prepare("SELECT id FROM users WHERE username = 'bc260400002'").get().id;
  db.prepare('INSERT INTO quiz_attempts (quiz_id, student_id, started_at, answers) VALUES (?,?,?,?)').run(qid, sid, new Date(Date.now() - 10 * 60e3).toISOString(), JSON.stringify({ [q]: 1 }));
  const s = new Client();
  await s.login('bc260400002', 'student123');
  const page = await s.get(`/courses/${id}/quizzes/${qid}`);
  assert.match(page.text, /You submitted this quiz/);
  assert.equal(db.prepare('SELECT score FROM quiz_attempts WHERE quiz_id = ?').get(qid).score, 2);
});

test('GDB: one post per student, hidden from classmates until closed, graded', async () => {
  const id = cid('CS101');
  const gid = db.prepare('SELECT id FROM gdbs WHERE course_id = ?').get(id).id;
  const a = new Client(); await a.login('bc260400001', 'student123');
  const b = new Client(); await b.login('bc260400002', 'student123');
  const body = 'Computers have made learning accessible across Pakistan through online lectures.';
  assert.equal((await a.post(`/courses/${id}/gdb/${gid}/post`, { body }, `/courses/${id}/gdb/${gid}`)).status, 302);
  await a.post(`/courses/${id}/gdb/${gid}/post`, { body: body + ' again' }, `/courses/${id}/gdb/${gid}`);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM gdb_posts WHERE gdb_id = ?').get(gid).n, 1);
  assert.doesNotMatch((await b.get(`/courses/${id}/gdb/${gid}`)).text, /accessible across Pakistan/);
  const t = new Client(); await t.login('dr.ahmed', 'teacher123');
  const pid = db.prepare('SELECT id FROM gdb_posts WHERE gdb_id = ?').get(gid).id;
  assert.equal((await t.post(`/courses/${id}/gdb/${gid}/grade/${pid}`, { marks: '4' }, `/courses/${id}/gdb/${gid}`)).status, 302);
  assert.equal((await t.post(`/courses/${id}/gdb/${gid}/grade/${pid}`, { marks: '9' }, `/courses/${id}/gdb/${gid}`)).status, 400);
});

test('MDB: student post waits for moderation', async () => {
  const id = cid('CS101');
  const s = new Client(); await s.login('bc260400003', 'student123');
  const r = await s.post(`/courses/${id}/mdb`, { title: 'Quiz doubt', body: 'Is Quiz 1 from Lessons 1 and 2?' }, `/courses/${id}/mdb`);
  const tid = r.location.split('/').pop();
  const o = new Client(); await o.login('bc260400004', 'student123');
  assert.doesNotMatch((await o.get(`/courses/${id}/mdb`)).text, /Quiz doubt/);
  assert.equal((await o.get(`/courses/${id}/mdb/${tid}`)).status, 404);
  const t = new Client(); await t.login('dr.ahmed', 'teacher123');
  assert.match((await t.get('/')).text, /pill-alert/);
  await t.post(`/courses/${id}/mdb/${tid}/moderate`, { action: 'approve' }, `/courses/${id}/mdb/${tid}`);
  await t.post(`/courses/${id}/mdb/${tid}/reply`, { body: 'Yes, Lessons 1 and 2.' }, `/courses/${id}/mdb/${tid}`);
  const seen = await o.get(`/courses/${id}/mdb/${tid}`);
  assert.match(seen.text, /Yes, Lessons 1 and 2/);
});

test('admin: create users in bulk, course and enrollment; instructor sees grade book CSV', async () => {
  const a = new Client();
  assert.equal(await a.login('admin', 'admin12345'), '/');
  assert.match((await a.get('/admin')).text, /Administration/);
  await a.post('/admin/users/import', { role: 'student', default_password: 'welcome123', csv: 'id,name,email,program,password\nbc260400010, Zainab Ali, , BS IT,\nbad id!, X' }, '/admin/users');
  assert.ok(db.prepare("SELECT 1 FROM users WHERE username = 'bc260400010'").get());
  const tId = db.prepare("SELECT id FROM users WHERE username = 'ms.sana'").get().id;
  const semId = db.prepare('SELECT id FROM semesters WHERE is_current = 1').get().id;
  await a.post('/admin/courses', { code: 'mgt101', title: 'Financial Accounting', credit_hours: '3', semester_id: String(semId), instructor_id: String(tId) }, '/admin/courses');
  const mid = db.prepare("SELECT id FROM courses WHERE code = 'MGT101'").get().id;
  await a.post(`/admin/courses/${mid}/enroll`, { students: 'bc260400010, nobody' }, `/admin/courses/${mid}`);
  const z = new Client();
  assert.equal(await z.login('bc260400010', 'welcome123'), '/');
  assert.match((await z.get('/')).text, /MGT101/);
  const t = new Client(); await t.login('dr.ahmed', 'teacher123');
  const csv = await t.get(`/courses/${cid('CS201')}/gradebook.csv`);
  assert.match(csv.text, /bc260400004.*8\.5/);
  // Instructor cannot open a course they do not teach.
  assert.equal((await t.get(`/courses/${mid}`)).status, 404);
});

test('every main page renders without errors for each role', async () => {
  const pages = ['/', '/notices', '/profile'];
  for (const [u, p] of [['bc260400001', 'student123'], ['dr.ahmed', 'teacher123']]) {
    const c = new Client(); await c.login(u, p);
    const id = cid('CS101');
    const list = [...pages, `/courses/${id}`, `/courses/${id}/lessons`, `/courses/${id}/announcements`, `/courses/${id}/assignments`, `/courses/${id}/quizzes`, `/courses/${id}/gdb`, `/courses/${id}/mdb`, `/courses/${id}/gradebook`];
    if (u === 'bc260400001') list.push('/calendar');
    else list.push(`/courses/${id}/students`, `/courses/${id}/lessons/new`, `/courses/${id}/assignments/new`);
    for (const url of list) {
      const r = await c.get(url);
      assert.equal(r.status, 200, `${u} ${url} -> ${r.status}`);
    }
    const aid = db.prepare('SELECT id FROM assignments WHERE course_id = ?').get(id).id;
    const qid = db.prepare('SELECT id FROM quizzes WHERE course_id = ?').get(id).id;
    for (const url of [`/courses/${id}/assignments/${aid}`, `/courses/${id}/quizzes/${qid}`]) assert.equal((await c.get(url)).status, 200, url);
  }
  const a = new Client(); await a.login('admin', 'admin12345');
  for (const url of ['/admin', '/admin/users', '/admin/courses', `/admin/courses/${cid('CS101')}`, '/admin/users/1']) assert.equal((await a.get(url)).status, 200, url);
});

test('login page quick links are public and admin can edit them', async () => {
  const anon = new Client();
  const login = await anon.get('/login');
  assert.match(login.text, /Enter Student ID/);
  assert.match(login.text, /Quick Links/);
  for (const url of ['/notices', '/datesheet', '/handbook', '/contact', '/help', '/forgot-password']) assert.equal((await anon.get(url)).status, 200, url);
  assert.equal((await anon.post('/datesheet', { title: 'x', body: 'y' }, '/login')).location, '/login');
  const a = new Client(); await a.login('admin', 'admin12345');
  await a.post('/datesheet', { title: 'Fall 2026 Datesheet', body: 'Finals start 10 Jan' }, '/datesheet');
  assert.match((await anon.get('/datesheet')).text, /Finals start 10 Jan/);
});
