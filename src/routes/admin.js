const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireRole, flash } = require('../util');

const router = express.Router();
router.use(requireRole('admin'));

function httpError(status, message) { const e = new Error(message); e.status = status; e.expose = true; return e; }
const ROLES = ['student', 'instructor', 'admin'];

router.get('/', (req, res) => {
  const stats = {
    students: db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'student'").get().n,
    instructors: db.prepare("SELECT COUNT(*) n FROM users WHERE role = 'instructor'").get().n,
    courses: db.prepare('SELECT COUNT(*) n FROM courses').get().n,
    enrollments: db.prepare('SELECT COUNT(*) n FROM enrollments').get().n,
  };
  const notices = db.prepare('SELECT * FROM announcements WHERE course_id IS NULL ORDER BY created_at DESC LIMIT 10').all();
  res.render('admin/index', { title: 'Administration', stats, notices });
});

/* ---------- Notice board ---------- */
router.post('/notices', (req, res) => {
  const { title, body } = req.body;
  if (!String(title || '').trim() || !String(body || '').trim()) throw httpError(400, 'A notice needs a title and a message.');
  db.prepare('INSERT INTO announcements (course_id, title, body, author_id) VALUES (NULL,?,?,?)').run(title.trim(), body.trim(), req.user.id);
  flash(req, 'success', 'Notice posted to all users.');
  res.redirect('/admin');
});
router.post('/notices/:id/delete', (req, res) => {
  db.prepare('DELETE FROM announcements WHERE id = ? AND course_id IS NULL').run(req.params.id);
  res.redirect('/admin');
});

/* ---------- Users ---------- */
router.get('/users', (req, res) => {
  const role = ROLES.includes(req.query.role) ? req.query.role : '';
  const q = String(req.query.q || '').trim();
  const users = db.prepare(`SELECT * FROM users WHERE (? = '' OR role = ?) AND (? = '' OR username LIKE ? OR name LIKE ?) ORDER BY role, username LIMIT 500`)
    .all(role, role, q, `%${q}%`, `%${q}%`);
  res.render('admin/users', { title: 'Users', users, role, q });
});

function createUser({ username, name, email, role, program, password }) {
  username = String(username || '').trim().toLowerCase();
  name = String(name || '').trim();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw httpError(400, `"${username}" is not a valid ID. Use letters, digits, dot, dash or underscore.`);
  if (!name) throw httpError(400, 'Name is required.');
  if (!ROLES.includes(role)) throw httpError(400, 'Choose a role.');
  if (String(password || '').length < 8) throw httpError(400, 'The password must be at least 8 characters.');
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw httpError(400, `The ID ${username} is already taken.`);
  return db.prepare('INSERT INTO users (username, password_hash, name, email, role, program) VALUES (?,?,?,?,?,?)')
    .run(username, bcrypt.hashSync(password, 10), name, String(email || '').trim() || null, role, String(program || '').trim() || null).lastInsertRowid;
}

router.post('/users', (req, res) => {
  createUser(req.body);
  flash(req, 'success', 'User created.');
  res.redirect('/admin/users');
});

// Bulk import: one user per line, "id, name, email, program, password".
router.post('/users/import', (req, res) => {
  const role = ROLES.includes(req.body.role) ? req.body.role : 'student';
  const lines = String(req.body.csv || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let made = 0;
  const errors = [];
  for (const line of lines) {
    const [username, name, email, program, password] = line.split(',').map((s) => (s || '').trim());
    if (/^(id|username|student id)$/i.test(username)) continue; // header row
    try { createUser({ username, name, email, program, role, password: password || req.body.default_password }); made++; } catch (e) { errors.push(`${username || '(blank)'}: ${e.message}`); }
  }
  flash(req, made ? 'success' : 'error', `Imported ${made} user(s).`);
  if (errors.length) flash(req, 'error', errors.slice(0, 10).join(' | ') + (errors.length > 10 ? ` and ${errors.length - 10} more` : ''));
  res.redirect('/admin/users');
});

router.get('/users/:id', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw httpError(404, 'User not found.');
  const courses = u.role === 'instructor'
    ? db.prepare('SELECT c.*, s.name AS semester FROM courses c LEFT JOIN semesters s ON s.id = c.semester_id WHERE c.instructor_id = ?').all(u.id)
    : db.prepare('SELECT c.*, s.name AS semester FROM courses c JOIN enrollments e ON e.course_id = c.id LEFT JOIN semesters s ON s.id = c.semester_id WHERE e.user_id = ?').all(u.id);
  res.render('admin/user', { title: u.name, u, courses });
});

router.post('/users/:id', (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) throw httpError(404, 'User not found.');
  const b = req.body;
  const role = ROLES.includes(b.role) ? b.role : u.role;
  const active = b.active ? 1 : 0;
  if (u.id === req.user.id && (role !== 'admin' || !active)) throw httpError(400, 'You cannot remove your own admin access.');
  db.prepare('UPDATE users SET name = ?, email = ?, role = ?, program = ?, active = ? WHERE id = ?')
    .run(String(b.name || u.name).trim(), String(b.email || '').trim() || null, role, String(b.program || '').trim() || null, active, u.id);
  if (b.password) {
    if (b.password.length < 8) throw httpError(400, 'The password must be at least 8 characters.');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(b.password, 10), u.id);
    db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?").run(u.id);
  }
  if (!active) db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?").run(u.id);
  flash(req, 'success', 'User saved.');
  res.redirect(`/admin/users/${u.id}`);
});

/* ---------- Semesters ---------- */
router.post('/semesters', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) throw httpError(400, 'Semester name is required.');
  db.transaction(() => {
    if (req.body.current) db.prepare('UPDATE semesters SET is_current = 0').run();
    db.prepare('INSERT INTO semesters (name, is_current) VALUES (?, ?)').run(name, req.body.current ? 1 : 0);
  })();
  flash(req, 'success', 'Semester added.');
  res.redirect('/admin/courses');
});
router.post('/semesters/:id/current', (req, res) => {
  db.transaction(() => {
    db.prepare('UPDATE semesters SET is_current = 0').run();
    db.prepare('UPDATE semesters SET is_current = 1 WHERE id = ?').run(req.params.id);
  })();
  res.redirect('/admin/courses');
});

/* ---------- Courses & enrollment ---------- */
router.get('/courses', (req, res) => {
  const semesters = db.prepare('SELECT * FROM semesters ORDER BY id DESC').all();
  const sem = req.query.semester !== undefined ? parseInt(req.query.semester, 10) || 0 : (semesters.find((s) => s.is_current) || {}).id || 0;
  const courses = db.prepare(`SELECT c.*, s.name AS semester, u.name AS instructor_name, (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id) AS students
    FROM courses c LEFT JOIN semesters s ON s.id = c.semester_id LEFT JOIN users u ON u.id = c.instructor_id
    WHERE (? = 0 OR c.semester_id = ?) ORDER BY c.code`).all(sem, sem);
  const instructors = db.prepare("SELECT id, name, username FROM users WHERE role = 'instructor' AND active = 1 ORDER BY name").all();
  res.render('admin/courses', { title: 'Courses', courses, semesters, instructors, sem });
});

router.post('/courses', (req, res) => {
  const b = req.body;
  const code = String(b.code || '').trim().toUpperCase();
  if (!code || !String(b.title || '').trim()) throw httpError(400, 'Course code and title are required.');
  try {
    db.prepare('INSERT INTO courses (code, title, credit_hours, description, semester_id, instructor_id) VALUES (?,?,?,?,?,?)')
      .run(code, b.title.trim(), parseInt(b.credit_hours, 10) || 3, b.description || null, parseInt(b.semester_id, 10) || null, parseInt(b.instructor_id, 10) || null);
  } catch (e) {
    if (/UNIQUE/.test(e.message)) throw httpError(400, `${code} already exists in that semester.`);
    throw e;
  }
  flash(req, 'success', 'Course created.');
  res.redirect('/admin/courses');
});

function getCourse(id) {
  const c = db.prepare('SELECT c.*, s.name AS semester FROM courses c LEFT JOIN semesters s ON s.id = c.semester_id WHERE c.id = ?').get(id);
  if (!c) throw httpError(404, 'Course not found.');
  return c;
}

router.get('/courses/:id', (req, res) => {
  const c = getCourse(req.params.id);
  const students = db.prepare('SELECT u.* FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.course_id = ? ORDER BY u.username').all(c.id);
  const instructors = db.prepare("SELECT id, name, username FROM users WHERE role = 'instructor' AND active = 1 ORDER BY name").all();
  const semesters = db.prepare('SELECT * FROM semesters ORDER BY id DESC').all();
  res.render('admin/course', { title: c.code, c, students, instructors, semesters });
});

router.post('/courses/:id', (req, res) => {
  const c = getCourse(req.params.id);
  const b = req.body;
  db.prepare('UPDATE courses SET code = ?, title = ?, credit_hours = ?, semester_id = ?, instructor_id = ? WHERE id = ?')
    .run(String(b.code || c.code).trim().toUpperCase(), String(b.title || c.title).trim(), parseInt(b.credit_hours, 10) || c.credit_hours, parseInt(b.semester_id, 10) || null, parseInt(b.instructor_id, 10) || null, c.id);
  flash(req, 'success', 'Course saved.');
  res.redirect(`/admin/courses/${c.id}`);
});

router.post('/courses/:id/delete', (req, res) => {
  const c = getCourse(req.params.id);
  if (req.body.confirm !== c.code) throw httpError(400, `Type ${c.code} to confirm deleting the course and all its content.`);
  db.prepare('DELETE FROM courses WHERE id = ?').run(c.id);
  flash(req, 'success', `${c.code} deleted.`);
  res.redirect('/admin/courses');
});

// Enroll students by pasting their IDs (separated by spaces, commas or new lines).
router.post('/courses/:id/enroll', (req, res) => {
  const c = getCourse(req.params.id);
  const ids = String(req.body.students || '').split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const find = db.prepare("SELECT id FROM users WHERE username = ? AND role = 'student'");
  const add = db.prepare('INSERT OR IGNORE INTO enrollments (user_id, course_id) VALUES (?, ?)');
  let added = 0;
  const missing = [];
  db.transaction(() => {
    for (const id of ids) {
      const u = find.get(id);
      if (!u) missing.push(id);
      else added += add.run(u.id, c.id).changes;
    }
  })();
  flash(req, 'success', `Enrolled ${added} student(s).`);
  if (missing.length) flash(req, 'error', `No student found with ID: ${missing.join(', ')}`);
  res.redirect(`/admin/courses/${c.id}`);
});

router.post('/courses/:id/unenroll/:uid', (req, res) => {
  db.prepare('DELETE FROM enrollments WHERE course_id = ? AND user_id = ?').run(req.params.id, req.params.uid);
  res.redirect(`/admin/courses/${req.params.id}`);
});

module.exports = router;
