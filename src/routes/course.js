const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { requireLogin, flash, fromLocalInput, num, parseDate, status } = require('../util');
const { getCourse, canView, canManage, gradebook, lessonProgress } = require('../access');
const { upload, UPLOAD_DIR } = require('../upload');

const router = express.Router();
router.use(requireLogin);

function httpError(status, message) { const e = new Error(message); e.status = status; e.expose = true; return e; }
function removeUpload(name) { if (name) fs.unlink(path.join(UPLOAD_DIR, path.basename(name)), () => {}); }
const nowIso = () => new Date().toISOString();

function embedUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (/youtube\.com$/.test(u.hostname.replace(/^www\.|^m\./, '')) && u.searchParams.get('v')) return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(u.searchParams.get('v'))}`;
    if (u.hostname === 'youtu.be') return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(u.pathname.slice(1))}`;
    if (/youtube(-nocookie)?\.com$/.test(u.hostname.replace(/^www\./, '')) && u.pathname.startsWith('/embed/')) return url;
    if (u.hostname === 'vimeo.com') return `https://player.vimeo.com/video/${encodeURIComponent(u.pathname.slice(1))}`;
  } catch { /* not a URL */ }
  return null;
}

// Load the course for every /courses/:cid/... route and check access.
router.use('/:cid', (req, res, next) => {
  const course = getCourse(parseInt(req.params.cid, 10));
  if (!course || !canView(req.user, course)) return next(httpError(404, 'Course not found, or you are not enrolled in it.'));
  req.course = course;
  req.manage = canManage(req.user, course);
  res.locals.course = course;
  res.locals.manage = req.manage;
  next();
});

function manager(req, res, next) {
  if (!req.manage) return next(httpError(403, 'Only the course instructor can do that.'));
  next();
}
function student(req, res, next) {
  if (req.user.role !== 'student') return next(httpError(403, 'Only students can do that.'));
  next();
}
const base = (req) => `/courses/${req.course.id}`;
function dates(req) {
  const opens = fromLocalInput(req.body.opens_at) || nowIso();
  const due = fromLocalInput(req.body.due_at);
  if (!due) throw httpError(400, 'Please give a due date.');
  if (due <= opens) throw httpError(400, 'The due date must be after the opening date.');
  return { opens, due };
}

/* ---------------- Course home ---------------- */
router.get('/:cid', (req, res) => {
  const c = req.course;
  const news = db.prepare('SELECT a.*, u.name AS author FROM announcements a LEFT JOIN users u ON u.id = a.author_id WHERE a.course_id = ? ORDER BY a.created_at DESC LIMIT 3').all(c.id);
  const counts = {
    lessons: db.prepare('SELECT COUNT(*) n FROM lessons WHERE course_id = ?').get(c.id).n,
    assignments: db.prepare('SELECT COUNT(*) n FROM assignments WHERE course_id = ?').get(c.id).n,
    quizzes: db.prepare('SELECT COUNT(*) n FROM quizzes WHERE course_id = ?').get(c.id).n,
    gdbs: db.prepare('SELECT COUNT(*) n FROM gdbs WHERE course_id = ?').get(c.id).n,
    students: db.prepare('SELECT COUNT(*) n FROM enrollments WHERE course_id = ?').get(c.id).n,
  };
  const progress = req.user.role === 'student' ? lessonProgress(c.id, req.user.id) : null;
  res.render('course/home', { title: c.code, news, counts, progress });
});

router.post('/:cid/edit', manager, (req, res) => {
  db.prepare('UPDATE courses SET description = ? WHERE id = ?').run(String(req.body.description || ''), req.course.id);
  flash(req, 'success', 'Course overview saved.');
  res.redirect(base(req));
});

/* ---------------- Lessons (video lectures + handouts) ---------------- */
router.get('/:cid/lessons', (req, res) => {
  const lessons = db.prepare(`SELECT l.*, (SELECT 1 FROM lesson_views v WHERE v.lesson_id = l.id AND v.user_id = ?) AS seen
    FROM lessons l WHERE l.course_id = ? ORDER BY l.number, l.id`).all(req.user.id, req.course.id);
  res.render('course/lessons', { title: `${req.course.code} Lessons`, lessons });
});

router.get('/:cid/lessons/new', manager, (req, res) => {
  const next = db.prepare('SELECT COALESCE(MAX(number),0)+1 n FROM lessons WHERE course_id = ?').get(req.course.id).n;
  res.render('course/lesson-form', { title: 'New lesson', lesson: { number: next } });
});

router.post('/:cid/lessons', manager, upload.single('handout'), (req, res) => {
  const b = req.body;
  if (!String(b.title || '').trim()) throw httpError(400, 'Please give the lesson a title.');
  db.prepare('INSERT INTO lessons (course_id, number, title, video_url, content, handout_file, handout_name) VALUES (?,?,?,?,?,?,?)')
    .run(req.course.id, parseInt(b.number, 10) || 1, b.title.trim(), String(b.video_url || '').trim() || null, b.content || null, req.file ? req.file.filename : null, req.file ? req.file.originalname : null);
  flash(req, 'success', 'Lesson added.');
  res.redirect(`${base(req)}/lessons`);
});

function getLesson(req) {
  const l = db.prepare('SELECT * FROM lessons WHERE id = ? AND course_id = ?').get(req.params.lid, req.course.id);
  if (!l) throw httpError(404, 'Lesson not found.');
  return l;
}

router.get('/:cid/lessons/:lid', (req, res) => {
  const lesson = getLesson(req);
  if (req.user.role === 'student') db.prepare('INSERT OR IGNORE INTO lesson_views (lesson_id, user_id) VALUES (?, ?)').run(lesson.id, req.user.id);
  const siblings = db.prepare('SELECT id, number, title FROM lessons WHERE course_id = ? ORDER BY number, id').all(req.course.id);
  const idx = siblings.findIndex((s) => s.id === lesson.id);
  res.render('course/lesson', { title: `Lesson ${lesson.number}`, lesson, embed: embedUrl(lesson.video_url), prev: siblings[idx - 1], next: siblings[idx + 1] });
});

router.get('/:cid/lessons/:lid/edit', manager, (req, res) => {
  res.render('course/lesson-form', { title: 'Edit lesson', lesson: getLesson(req) });
});

router.post('/:cid/lessons/:lid', manager, upload.single('handout'), (req, res) => {
  const l = getLesson(req);
  const b = req.body;
  let file = l.handout_file, name = l.handout_name;
  if (req.file) { removeUpload(file); file = req.file.filename; name = req.file.originalname; }
  else if (b.remove_handout) { removeUpload(file); file = null; name = null; }
  db.prepare('UPDATE lessons SET number = ?, title = ?, video_url = ?, content = ?, handout_file = ?, handout_name = ? WHERE id = ?')
    .run(parseInt(b.number, 10) || l.number, String(b.title || l.title).trim(), String(b.video_url || '').trim() || null, b.content || null, file, name, l.id);
  flash(req, 'success', 'Lesson saved.');
  res.redirect(`${base(req)}/lessons/${l.id}`);
});

router.post('/:cid/lessons/:lid/delete', manager, (req, res) => {
  const l = getLesson(req);
  removeUpload(l.handout_file);
  db.prepare('DELETE FROM lessons WHERE id = ?').run(l.id);
  flash(req, 'success', 'Lesson deleted.');
  res.redirect(`${base(req)}/lessons`);
});

/* ---------------- Announcements ---------------- */
router.get('/:cid/announcements', (req, res) => {
  const items = db.prepare('SELECT a.*, u.name AS author FROM announcements a LEFT JOIN users u ON u.id = a.author_id WHERE a.course_id = ? ORDER BY a.created_at DESC').all(req.course.id);
  res.render('course/announcements', { title: `${req.course.code} Announcements`, items });
});

router.post('/:cid/announcements', manager, (req, res) => {
  const { title, body } = req.body;
  if (!String(title || '').trim() || !String(body || '').trim()) throw httpError(400, 'An announcement needs a title and a message.');
  db.prepare('INSERT INTO announcements (course_id, title, body, author_id) VALUES (?,?,?,?)').run(req.course.id, title.trim(), body.trim(), req.user.id);
  flash(req, 'success', 'Announcement posted.');
  res.redirect(`${base(req)}/announcements`);
});

router.post('/:cid/announcements/:id/delete', manager, (req, res) => {
  db.prepare('DELETE FROM announcements WHERE id = ? AND course_id = ?').run(req.params.id, req.course.id);
  flash(req, 'success', 'Announcement deleted.');
  res.redirect(`${base(req)}/announcements`);
});

/* ---------------- Assignments ---------------- */
router.get('/:cid/assignments', (req, res) => {
  const items = db.prepare(`SELECT a.*,
      (SELECT COUNT(*) FROM assignment_submissions s WHERE s.assignment_id = a.id) AS submissions,
      (SELECT COUNT(*) FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.marks IS NULL) AS ungraded,
      (SELECT submitted_at FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.student_id = ?) AS my_submitted,
      (SELECT marks FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.student_id = ?) AS my_marks
    FROM assignments a WHERE a.course_id = ? ORDER BY a.due_at`).all(req.user.id, req.user.id, req.course.id);
  res.render('course/assignments', { title: `${req.course.code} Assignments`, items });
});

router.get('/:cid/assignments/new', manager, (req, res) => res.render('course/assignment-form', { title: 'New assignment', a: { total_marks: 10 } }));

router.post('/:cid/assignments', manager, upload.single('file'), (req, res) => {
  const b = req.body;
  if (!String(b.title || '').trim()) throw httpError(400, 'Please give the assignment a title.');
  const { opens, due } = dates(req);
  const r = db.prepare('INSERT INTO assignments (course_id, title, instructions, total_marks, opens_at, due_at, file, file_name) VALUES (?,?,?,?,?,?,?,?)')
    .run(req.course.id, b.title.trim(), b.instructions || null, num(b.total_marks, 10), opens, due, req.file ? req.file.filename : null, req.file ? req.file.originalname : null);
  flash(req, 'success', 'Assignment created.');
  res.redirect(`${base(req)}/assignments/${r.lastInsertRowid}`);
});

function getAssignment(req) {
  const a = db.prepare('SELECT * FROM assignments WHERE id = ? AND course_id = ?').get(req.params.aid, req.course.id);
  if (!a) throw httpError(404, 'Assignment not found.');
  return a;
}

router.get('/:cid/assignments/:aid', (req, res) => {
  const a = getAssignment(req);
  if (req.manage) {
    const subs = db.prepare(`SELECT u.id AS student_id, u.username, u.name, s.* FROM enrollments e JOIN users u ON u.id = e.user_id
      LEFT JOIN assignment_submissions s ON s.assignment_id = ? AND s.student_id = u.id WHERE e.course_id = ? ORDER BY u.username`).all(a.id, req.course.id);
    return res.render('course/assignment-manage', { title: a.title, a, subs });
  }
  const mine = db.prepare('SELECT * FROM assignment_submissions WHERE assignment_id = ? AND student_id = ?').get(a.id, req.user.id);
  res.render('course/assignment', { title: a.title, a, mine });
});

router.get('/:cid/assignments/:aid/edit', manager, (req, res) => res.render('course/assignment-form', { title: 'Edit assignment', a: getAssignment(req) }));

router.post('/:cid/assignments/:aid/edit', manager, upload.fields([{ name: 'file', maxCount: 1 }, { name: 'solution', maxCount: 1 }]), (req, res) => {
  const a = getAssignment(req);
  const b = req.body;
  const { opens, due } = dates(req);
  const f = (req.files && req.files.file && req.files.file[0]) || null;
  const s = (req.files && req.files.solution && req.files.solution[0]) || null;
  if (f) removeUpload(a.file);
  if (s) removeUpload(a.solution_file);
  db.prepare(`UPDATE assignments SET title = ?, instructions = ?, total_marks = ?, opens_at = ?, due_at = ?, file = ?, file_name = ?, solution_file = ?, solution_name = ? WHERE id = ?`)
    .run(String(b.title || a.title).trim(), b.instructions || null, num(b.total_marks, a.total_marks), opens, due,
      f ? f.filename : a.file, f ? f.originalname : a.file_name, s ? s.filename : a.solution_file, s ? s.originalname : a.solution_name, a.id);
  flash(req, 'success', 'Assignment saved.');
  res.redirect(`${base(req)}/assignments/${a.id}`);
});

router.post('/:cid/assignments/:aid/delete', manager, (req, res) => {
  const a = getAssignment(req);
  for (const s of db.prepare('SELECT file FROM assignment_submissions WHERE assignment_id = ?').all(a.id)) removeUpload(s.file);
  removeUpload(a.file); removeUpload(a.solution_file);
  db.prepare('DELETE FROM assignments WHERE id = ?').run(a.id);
  flash(req, 'success', 'Assignment deleted.');
  res.redirect(`${base(req)}/assignments`);
});

router.post('/:cid/assignments/:aid/submit', student, upload.single('file'), (req, res) => {
  const a = getAssignment(req);
  if (status(a.opens_at, a.due_at) !== 'open') { if (req.file) removeUpload(req.file.filename); throw httpError(400, 'This assignment is not open for submission.'); }
  if (!req.file) throw httpError(400, 'Please choose a file to upload.');
  const prev = db.prepare('SELECT * FROM assignment_submissions WHERE assignment_id = ? AND student_id = ?').get(a.id, req.user.id);
  if (prev) {
    removeUpload(prev.file);
    db.prepare('UPDATE assignment_submissions SET file = ?, file_name = ?, submitted_at = ?, marks = NULL, feedback = NULL, graded_at = NULL WHERE id = ?').run(req.file.filename, req.file.originalname, nowIso(), prev.id);
  } else {
    db.prepare('INSERT INTO assignment_submissions (assignment_id, student_id, file, file_name, submitted_at) VALUES (?,?,?,?,?)').run(a.id, req.user.id, req.file.filename, req.file.originalname, nowIso());
  }
  flash(req, 'success', prev ? 'Your new file replaced the earlier submission.' : 'Assignment submitted.');
  res.redirect(`${base(req)}/assignments/${a.id}`);
});

router.post('/:cid/assignments/:aid/grade/:sid', manager, (req, res) => {
  const a = getAssignment(req);
  const marks = num(req.body.marks, NaN);
  if (!Number.isFinite(marks) || marks < 0 || marks > a.total_marks) throw httpError(400, `Marks must be between 0 and ${a.total_marks}.`);
  db.prepare('UPDATE assignment_submissions SET marks = ?, feedback = ?, graded_at = ? WHERE id = ? AND assignment_id = ?').run(marks, req.body.feedback || null, nowIso(), req.params.sid, a.id);
  flash(req, 'success', 'Marks saved.');
  res.redirect(`${base(req)}/assignments/${a.id}#sub-${req.params.sid}`);
});

/* ---------------- Quizzes ---------------- */
function quizTotal(qid) { return db.prepare('SELECT COALESCE(SUM(marks),0) t, COUNT(*) n FROM quiz_questions WHERE quiz_id = ?').get(qid); }

function attemptDeadline(quiz, attempt) {
  const byDuration = parseDate(attempt.started_at).getTime() + quiz.duration_minutes * 60e3;
  return Math.min(byDuration, parseDate(quiz.due_at).getTime());
}

function finalizeAttempt(quiz, attempt, answers) {
  const qs = db.prepare('SELECT id, correct_index, marks FROM quiz_questions WHERE quiz_id = ?').all(quiz.id);
  let score = 0;
  for (const q of qs) if (answers[q.id] !== undefined && Number(answers[q.id]) === q.correct_index) score += q.marks;
  db.prepare('UPDATE quiz_attempts SET submitted_at = ?, answers = ?, score = ? WHERE id = ?').run(nowIso(), JSON.stringify(answers), score, attempt.id);
  return score;
}

// Close attempts whose time ran out without a submit, using the answers saved so far.
function closeExpired(quiz) {
  const open = db.prepare('SELECT * FROM quiz_attempts WHERE quiz_id = ? AND submitted_at IS NULL').all(quiz.id);
  for (const t of open) if (Date.now() > attemptDeadline(quiz, t) + 60e3) finalizeAttempt(quiz, t, JSON.parse(t.answers || '{}'));
}

function getQuiz(req) {
  const q = db.prepare('SELECT * FROM quizzes WHERE id = ? AND course_id = ?').get(req.params.qid, req.course.id);
  if (!q) throw httpError(404, 'Quiz not found.');
  closeExpired(q);
  return q;
}

router.get('/:cid/quizzes', (req, res) => {
  const items = db.prepare(`SELECT q.*, (SELECT COALESCE(SUM(marks),0) FROM quiz_questions WHERE quiz_id = q.id) AS total,
      (SELECT COUNT(*) FROM quiz_questions WHERE quiz_id = q.id) AS questions,
      (SELECT COUNT(*) FROM quiz_attempts t WHERE t.quiz_id = q.id AND t.submitted_at IS NOT NULL) AS attempts,
      (SELECT submitted_at FROM quiz_attempts t WHERE t.quiz_id = q.id AND t.student_id = ?) AS my_submitted,
      (SELECT score FROM quiz_attempts t WHERE t.quiz_id = q.id AND t.student_id = ?) AS my_score
    FROM quizzes q WHERE q.course_id = ? ORDER BY q.due_at`).all(req.user.id, req.user.id, req.course.id);
  res.render('course/quizzes', { title: `${req.course.code} Quizzes`, items });
});

router.post('/:cid/quizzes', manager, (req, res) => {
  const b = req.body;
  if (!String(b.title || '').trim()) throw httpError(400, 'Please give the quiz a title.');
  const { opens, due } = dates(req);
  const r = db.prepare('INSERT INTO quizzes (course_id, title, duration_minutes, opens_at, due_at) VALUES (?,?,?,?,?)')
    .run(req.course.id, b.title.trim(), Math.max(1, parseInt(b.duration_minutes, 10) || 15), opens, due);
  flash(req, 'success', 'Quiz created. Now add its questions.');
  res.redirect(`${base(req)}/quizzes/${r.lastInsertRowid}`);
});

router.get('/:cid/quizzes/:qid', (req, res) => {
  const quiz = getQuiz(req);
  const total = quizTotal(quiz.id);
  if (req.manage) {
    const questions = db.prepare('SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY id').all(quiz.id).map((q) => ({ ...q, options: JSON.parse(q.options) }));
    const results = db.prepare(`SELECT u.username, u.name, t.started_at, t.submitted_at, t.score FROM enrollments e JOIN users u ON u.id = e.user_id
      LEFT JOIN quiz_attempts t ON t.quiz_id = ? AND t.student_id = u.id WHERE e.course_id = ? ORDER BY u.username`).all(quiz.id, req.course.id);
    return res.render('course/quiz-manage', { title: quiz.title, quiz, questions, results, total });
  }
  const attempt = db.prepare('SELECT * FROM quiz_attempts WHERE quiz_id = ? AND student_id = ?').get(quiz.id, req.user.id);
  let review = null;
  // Like VU, answers are revealed only once the quiz has closed for everyone.
  if (attempt && attempt.submitted_at && new Date() > parseDate(quiz.due_at)) {
    const ans = JSON.parse(attempt.answers || '{}');
    review = db.prepare('SELECT * FROM quiz_questions WHERE quiz_id = ? ORDER BY id').all(quiz.id).map((q) => ({ ...q, options: JSON.parse(q.options), chosen: ans[q.id] !== undefined ? Number(ans[q.id]) : null }));
  }
  res.render('course/quiz', { title: quiz.title, quiz, attempt, total, review });
});

router.post('/:cid/quizzes/:qid/edit', manager, (req, res) => {
  const quiz = getQuiz(req);
  const { opens, due } = dates(req);
  db.prepare('UPDATE quizzes SET title = ?, duration_minutes = ?, opens_at = ?, due_at = ? WHERE id = ?')
    .run(String(req.body.title || quiz.title).trim(), Math.max(1, parseInt(req.body.duration_minutes, 10) || quiz.duration_minutes), opens, due, quiz.id);
  flash(req, 'success', 'Quiz saved.');
  res.redirect(`${base(req)}/quizzes/${quiz.id}`);
});

router.post('/:cid/quizzes/:qid/delete', manager, (req, res) => {
  db.prepare('DELETE FROM quizzes WHERE id = ? AND course_id = ?').run(req.params.qid, req.course.id);
  flash(req, 'success', 'Quiz deleted.');
  res.redirect(`${base(req)}/quizzes`);
});

router.post('/:cid/quizzes/:qid/questions', manager, (req, res) => {
  const quiz = getQuiz(req);
  if (db.prepare('SELECT 1 FROM quiz_attempts WHERE quiz_id = ?').get(quiz.id)) throw httpError(400, 'Students have already started this quiz, so its questions can no longer change.');
  const options = [req.body.opt0, req.body.opt1, req.body.opt2, req.body.opt3, req.body.opt4].map((o) => String(o || '').trim()).filter(Boolean);
  const correct = parseInt(req.body.correct, 10);
  if (!String(req.body.question || '').trim()) throw httpError(400, 'Please write the question.');
  if (options.length < 2) throw httpError(400, 'A question needs at least two options.');
  if (!(correct >= 0 && correct < options.length)) throw httpError(400, 'Please choose which option is correct.');
  db.prepare('INSERT INTO quiz_questions (quiz_id, question, options, correct_index, marks) VALUES (?,?,?,?,?)')
    .run(quiz.id, req.body.question.trim(), JSON.stringify(options), correct, Math.max(0, num(req.body.marks, 1)));
  flash(req, 'success', 'Question added.');
  res.redirect(`${base(req)}/quizzes/${quiz.id}#add`);
});

router.post('/:cid/quizzes/:qid/questions/:id/delete', manager, (req, res) => {
  const quiz = getQuiz(req);
  if (db.prepare('SELECT 1 FROM quiz_attempts WHERE quiz_id = ?').get(quiz.id)) throw httpError(400, 'Students have already started this quiz, so its questions can no longer change.');
  db.prepare('DELETE FROM quiz_questions WHERE id = ? AND quiz_id = ?').run(req.params.id, quiz.id);
  res.redirect(`${base(req)}/quizzes/${quiz.id}`);
});

router.post('/:cid/quizzes/:qid/start', student, (req, res) => {
  const quiz = getQuiz(req);
  if (status(quiz.opens_at, quiz.due_at) !== 'open') throw httpError(400, 'This quiz is not open.');
  if (!quizTotal(quiz.id).n) throw httpError(400, 'This quiz has no questions yet.');
  db.prepare('INSERT OR IGNORE INTO quiz_attempts (quiz_id, student_id, started_at, answers) VALUES (?,?,?,?)').run(quiz.id, req.user.id, nowIso(), '{}');
  res.redirect(`${base(req)}/quizzes/${quiz.id}/attempt`);
});

router.get('/:cid/quizzes/:qid/attempt', student, (req, res) => {
  const quiz = getQuiz(req);
  const attempt = db.prepare('SELECT * FROM quiz_attempts WHERE quiz_id = ? AND student_id = ?').get(quiz.id, req.user.id);
  if (!attempt || attempt.submitted_at) return res.redirect(`${base(req)}/quizzes/${quiz.id}`);
  const deadline = attemptDeadline(quiz, attempt);
  const saved = JSON.parse(attempt.answers || '{}');
  // Correct answers are never sent to the browser.
  const questions = db.prepare('SELECT id, question, options, marks FROM quiz_questions WHERE quiz_id = ? ORDER BY id').all(quiz.id).map((q) => ({ ...q, options: JSON.parse(q.options) }));
  res.render('course/quiz-attempt', { title: quiz.title, quiz, questions, saved, deadline, remaining: Math.max(0, Math.floor((deadline - Date.now()) / 1000)) });
});

function collectAnswers(body, quizId) {
  const ids = new Set(db.prepare('SELECT id FROM quiz_questions WHERE quiz_id = ?').all(quizId).map((r) => String(r.id)));
  const out = {};
  for (const [k, v] of Object.entries(body)) {
    const m = /^q_(\d+)$/.exec(k);
    if (m && ids.has(m[1]) && v !== '') out[m[1]] = parseInt(v, 10);
  }
  return out;
}

// Autosave: called by the quiz page each time an answer changes.
router.post('/:cid/quizzes/:qid/save', student, (req, res) => {
  const quiz = getQuiz(req);
  const t = db.prepare('SELECT * FROM quiz_attempts WHERE quiz_id = ? AND student_id = ?').get(quiz.id, req.user.id);
  if (!t || t.submitted_at || Date.now() > attemptDeadline(quiz, t) + 60e3) return res.status(409).json({ ok: false });
  db.prepare('UPDATE quiz_attempts SET answers = ? WHERE id = ?').run(JSON.stringify(collectAnswers(req.body, quiz.id)), t.id);
  res.json({ ok: true });
});

router.post('/:cid/quizzes/:qid/submit', student, (req, res) => {
  const quiz = getQuiz(req);
  const t = db.prepare('SELECT * FROM quiz_attempts WHERE quiz_id = ? AND student_id = ?').get(quiz.id, req.user.id);
  if (!t) return res.redirect(`${base(req)}/quizzes/${quiz.id}`);
  if (!t.submitted_at) {
    const late = Date.now() > attemptDeadline(quiz, t) + 60e3;
    finalizeAttempt(quiz, t, late ? JSON.parse(t.answers || '{}') : collectAnswers(req.body, quiz.id));
    flash(req, late ? 'error' : 'success', late ? 'Time was up, so your last saved answers were submitted.' : 'Quiz submitted.');
  }
  res.redirect(`${base(req)}/quizzes/${quiz.id}`);
});

/* ---------------- GDB (Graded Discussion Board) ---------------- */
router.get('/:cid/gdb', (req, res) => {
  const items = db.prepare(`SELECT g.*, (SELECT COUNT(*) FROM gdb_posts p WHERE p.gdb_id = g.id) AS posts,
      (SELECT posted_at FROM gdb_posts p WHERE p.gdb_id = g.id AND p.student_id = ?) AS my_posted,
      (SELECT marks FROM gdb_posts p WHERE p.gdb_id = g.id AND p.student_id = ?) AS my_marks
    FROM gdbs g WHERE g.course_id = ? ORDER BY g.due_at`).all(req.user.id, req.user.id, req.course.id);
  res.render('course/gdbs', { title: `${req.course.code} GDB`, items });
});

router.post('/:cid/gdb', manager, (req, res) => {
  const b = req.body;
  if (!String(b.topic || '').trim()) throw httpError(400, 'Please give the GDB a topic.');
  const { opens, due } = dates(req);
  const r = db.prepare('INSERT INTO gdbs (course_id, topic, description, total_marks, opens_at, due_at) VALUES (?,?,?,?,?,?)')
    .run(req.course.id, b.topic.trim(), b.description || null, num(b.total_marks, 5), opens, due);
  flash(req, 'success', 'GDB created.');
  res.redirect(`${base(req)}/gdb/${r.lastInsertRowid}`);
});

function getGdb(req) {
  const g = db.prepare('SELECT * FROM gdbs WHERE id = ? AND course_id = ?').get(req.params.gid, req.course.id);
  if (!g) throw httpError(404, 'GDB not found.');
  return g;
}

router.get('/:cid/gdb/:gid', (req, res) => {
  const g = getGdb(req);
  const closed = new Date() > parseDate(g.due_at);
  const mine = db.prepare('SELECT * FROM gdb_posts WHERE gdb_id = ? AND student_id = ?').get(g.id, req.user.id);
  // Students see classmates' posts only after the GDB closes, so nobody can copy.
  const posts = req.manage || closed
    ? db.prepare('SELECT p.*, u.name, u.username FROM gdb_posts p JOIN users u ON u.id = p.student_id WHERE p.gdb_id = ? ORDER BY p.posted_at').all(g.id)
    : [];
  res.render('course/gdb', { title: g.topic, g, mine, posts, closed });
});

router.post('/:cid/gdb/:gid/edit', manager, (req, res) => {
  const g = getGdb(req);
  const { opens, due } = dates(req);
  db.prepare('UPDATE gdbs SET topic = ?, description = ?, total_marks = ?, opens_at = ?, due_at = ? WHERE id = ?')
    .run(String(req.body.topic || g.topic).trim(), req.body.description || null, num(req.body.total_marks, g.total_marks), opens, due, g.id);
  flash(req, 'success', 'GDB saved.');
  res.redirect(`${base(req)}/gdb/${g.id}`);
});

router.post('/:cid/gdb/:gid/delete', manager, (req, res) => {
  db.prepare('DELETE FROM gdbs WHERE id = ? AND course_id = ?').run(req.params.gid, req.course.id);
  flash(req, 'success', 'GDB deleted.');
  res.redirect(`${base(req)}/gdb`);
});

router.post('/:cid/gdb/:gid/post', student, (req, res) => {
  const g = getGdb(req);
  if (status(g.opens_at, g.due_at) !== 'open') throw httpError(400, 'This GDB is not open.');
  const body = String(req.body.body || '').trim();
  if (body.length < 20) throw httpError(400, 'Your GDB answer is too short.');
  // VU allows a single GDB post that cannot be edited afterwards.
  const r = db.prepare('INSERT OR IGNORE INTO gdb_posts (gdb_id, student_id, body, posted_at) VALUES (?,?,?,?)').run(g.id, req.user.id, body, nowIso());
  flash(req, r.changes ? 'success' : 'error', r.changes ? 'Your GDB answer was posted.' : 'You have already posted to this GDB.');
  res.redirect(`${base(req)}/gdb/${g.id}`);
});

router.post('/:cid/gdb/:gid/grade/:pid', manager, (req, res) => {
  const g = getGdb(req);
  const marks = num(req.body.marks, NaN);
  if (!Number.isFinite(marks) || marks < 0 || marks > g.total_marks) throw httpError(400, `Marks must be between 0 and ${g.total_marks}.`);
  db.prepare('UPDATE gdb_posts SET marks = ?, feedback = ? WHERE id = ? AND gdb_id = ?').run(marks, req.body.feedback || null, req.params.pid, g.id);
  flash(req, 'success', 'Marks saved.');
  res.redirect(`${base(req)}/gdb/${g.id}#post-${req.params.pid}`);
});

/* ---------------- MDB (Moderated Discussion Board) ---------------- */
router.get('/:cid/mdb', (req, res) => {
  const threads = db.prepare(`SELECT t.*, u.name AS author, u.role AS author_role,
      (SELECT COUNT(*) FROM mdb_replies r WHERE r.thread_id = t.id AND r.status = 'approved') AS replies,
      (SELECT COUNT(*) FROM mdb_replies r WHERE r.thread_id = t.id AND r.status = 'pending') AS pending_replies
    FROM mdb_threads t LEFT JOIN users u ON u.id = t.author_id
    WHERE t.course_id = ? AND (t.status = 'approved' OR ? OR t.author_id = ?)
    ORDER BY t.pinned DESC, t.created_at DESC`).all(req.course.id, req.manage ? 1 : 0, req.user.id);
  res.render('course/mdb', { title: `${req.course.code} MDB`, threads });
});

router.post('/:cid/mdb', (req, res) => {
  const title = String(req.body.title || '').trim();
  const body = String(req.body.body || '').trim();
  if (!title || !body) throw httpError(400, 'Please give your question a title and some detail.');
  const r = db.prepare('INSERT INTO mdb_threads (course_id, author_id, title, body, status) VALUES (?,?,?,?,?)')
    .run(req.course.id, req.user.id, title, body, req.manage ? 'approved' : 'pending');
  flash(req, 'success', req.manage ? 'Posted.' : 'Your question was sent to the moderator and will appear once approved.');
  res.redirect(`${base(req)}/mdb/${r.lastInsertRowid}`);
});

function getThread(req) {
  const t = db.prepare('SELECT t.*, u.name AS author, u.role AS author_role FROM mdb_threads t LEFT JOIN users u ON u.id = t.author_id WHERE t.id = ? AND t.course_id = ?').get(req.params.tid, req.course.id);
  if (!t || (t.status !== 'approved' && !req.manage && t.author_id !== req.user.id)) throw httpError(404, 'Discussion not found.');
  return t;
}

router.get('/:cid/mdb/:tid', (req, res) => {
  const t = getThread(req);
  const replies = db.prepare(`SELECT r.*, u.name AS author, u.role AS author_role FROM mdb_replies r LEFT JOIN users u ON u.id = r.author_id
    WHERE r.thread_id = ? AND (r.status = 'approved' OR ? OR r.author_id = ?) ORDER BY r.created_at`).all(t.id, req.manage ? 1 : 0, req.user.id);
  res.render('course/mdb-thread', { title: t.title, t, replies });
});

router.post('/:cid/mdb/:tid/reply', (req, res) => {
  const t = getThread(req);
  if (t.status !== 'approved') throw httpError(400, 'This discussion is waiting for approval.');
  const body = String(req.body.body || '').trim();
  if (!body) throw httpError(400, 'Please write a reply.');
  db.prepare('INSERT INTO mdb_replies (thread_id, author_id, body, status) VALUES (?,?,?,?)').run(t.id, req.user.id, body, req.manage ? 'approved' : 'pending');
  flash(req, 'success', req.manage ? 'Reply posted.' : 'Your reply was sent to the moderator.');
  res.redirect(`${base(req)}/mdb/${t.id}`);
});

router.post('/:cid/mdb/:tid/moderate', manager, (req, res) => {
  const t = getThread(req);
  const action = req.body.action;
  if (action === 'approve' || action === 'reject') db.prepare('UPDATE mdb_threads SET status = ? WHERE id = ?').run(action === 'approve' ? 'approved' : 'rejected', t.id);
  else if (action === 'pin') db.prepare('UPDATE mdb_threads SET pinned = 1 - pinned WHERE id = ?').run(t.id);
  else if (action === 'delete') { db.prepare('DELETE FROM mdb_threads WHERE id = ?').run(t.id); return res.redirect(`${base(req)}/mdb`); }
  res.redirect(`${base(req)}/mdb/${t.id}`);
});

router.post('/:cid/mdb/:tid/replies/:rid', manager, (req, res) => {
  const t = getThread(req);
  const action = req.body.action;
  if (action === 'delete') db.prepare('DELETE FROM mdb_replies WHERE id = ? AND thread_id = ?').run(req.params.rid, t.id);
  else if (action === 'approve' || action === 'reject') db.prepare('UPDATE mdb_replies SET status = ? WHERE id = ? AND thread_id = ?').run(action === 'approve' ? 'approved' : 'rejected', req.params.rid, t.id);
  res.redirect(`${base(req)}/mdb/${t.id}`);
});

/* ---------------- Grade book & roster ---------------- */
router.get('/:cid/gradebook', (req, res) => {
  if (!req.manage) return res.render('course/gradebook', { title: `${req.course.code} Grade Book`, gb: gradebook(req.course.id, req.user.id) });
  const students = db.prepare('SELECT u.id, u.username, u.name FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.course_id = ? ORDER BY u.username').all(req.course.id)
    .map((s) => ({ ...s, gb: gradebook(req.course.id, s.id) }));
  const columns = students.length ? students[0].gb.items.map((i) => ({ type: i.type, title: i.title, total: i.total })) : [];
  res.render('course/gradebook-manage', { title: `${req.course.code} Grade Book`, students, columns });
});

router.get('/:cid/gradebook.csv', manager, (req, res) => {
  const students = db.prepare('SELECT u.id, u.username, u.name FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.course_id = ? ORDER BY u.username').all(req.course.id)
    .map((s) => ({ ...s, gb: gradebook(req.course.id, s.id) }));
  const cols = students.length ? students[0].gb.items : [];
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Student ID', 'Name', ...cols.map((c) => `${c.type}: ${c.title} (${c.total})`), 'Obtained', 'Total'].map(esc).join(',')];
  for (const s of students) lines.push([s.username, s.name, ...s.gb.items.map((i) => (i.marks == null ? '' : i.marks)), s.gb.obtained, s.gb.possible].map(esc).join(','));
  res.set('Content-Type', 'text/csv').attachment(`${req.course.code}-gradebook.csv`).send(lines.join('\r\n'));
});

router.get('/:cid/students', manager, (req, res) => {
  const students = db.prepare(`SELECT u.id, u.username, u.name, u.email, u.program FROM enrollments e JOIN users u ON u.id = e.user_id WHERE e.course_id = ? ORDER BY u.username`).all(req.course.id)
    .map((s) => ({ ...s, progress: lessonProgress(req.course.id, s.id) }));
  res.render('course/students', { title: `${req.course.code} Students`, students });
});

module.exports = router;
