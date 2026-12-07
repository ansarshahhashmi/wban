const db = require('./db');

function getCourse(id) {
  return db.prepare(`SELECT c.*, s.name AS semester, u.name AS instructor_name, u.email AS instructor_email
    FROM courses c LEFT JOIN semesters s ON s.id = c.semester_id LEFT JOIN users u ON u.id = c.instructor_id
    WHERE c.id = ?`).get(id);
}

function canView(user, course) {
  if (!user || !course) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'instructor') return course.instructor_id === user.id;
  return !!db.prepare('SELECT 1 FROM enrollments WHERE user_id = ? AND course_id = ?').get(user.id, course.id);
}

function canManage(user, course) {
  if (!user || !course) return false;
  return user.role === 'admin' || (user.role === 'instructor' && course.instructor_id === user.id);
}

// Upcoming / open activities a student has not yet completed, across all their courses.
function studentTodo(userId) {
  const now = new Date().toISOString();
  const rows = [];
  for (const a of db.prepare(`SELECT a.id, a.title, a.due_at, a.opens_at, c.id AS course_id, c.code FROM assignments a
      JOIN courses c ON c.id = a.course_id JOIN enrollments e ON e.course_id = c.id AND e.user_id = ?
      WHERE a.due_at >= ? AND NOT EXISTS (SELECT 1 FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.student_id = ?)`).all(userId, now, userId)) {
    rows.push({ type: 'Assignment', title: a.title, code: a.code, opens_at: a.opens_at, due_at: a.due_at, url: `/courses/${a.course_id}/assignments/${a.id}` });
  }
  for (const q of db.prepare(`SELECT q.id, q.title, q.due_at, q.opens_at, c.id AS course_id, c.code FROM quizzes q
      JOIN courses c ON c.id = q.course_id JOIN enrollments e ON e.course_id = c.id AND e.user_id = ?
      WHERE q.due_at >= ? AND NOT EXISTS (SELECT 1 FROM quiz_attempts t WHERE t.quiz_id = q.id AND t.student_id = ? AND t.submitted_at IS NOT NULL)`).all(userId, now, userId)) {
    rows.push({ type: 'Quiz', title: q.title, code: q.code, opens_at: q.opens_at, due_at: q.due_at, url: `/courses/${q.course_id}/quizzes/${q.id}` });
  }
  for (const g of db.prepare(`SELECT g.id, g.topic, g.due_at, g.opens_at, c.id AS course_id, c.code FROM gdbs g
      JOIN courses c ON c.id = g.course_id JOIN enrollments e ON e.course_id = c.id AND e.user_id = ?
      WHERE g.due_at >= ? AND NOT EXISTS (SELECT 1 FROM gdb_posts p WHERE p.gdb_id = g.id AND p.student_id = ?)`).all(userId, now, userId)) {
    rows.push({ type: 'GDB', title: g.topic, code: g.code, opens_at: g.opens_at, due_at: g.due_at, url: `/courses/${g.course_id}/gdb/${g.id}` });
  }
  return rows.sort((a, b) => a.due_at.localeCompare(b.due_at));
}

// Grade book for one student in one course.
function gradebook(courseId, studentId) {
  const items = [];
  for (const a of db.prepare(`SELECT a.id, a.title, a.total_marks, a.due_at, s.marks, s.feedback, s.id AS sub_id FROM assignments a
      LEFT JOIN assignment_submissions s ON s.assignment_id = a.id AND s.student_id = ? WHERE a.course_id = ? ORDER BY a.due_at`).all(studentId, courseId)) {
    items.push({ type: 'Assignment', title: a.title, total: a.total_marks, marks: a.marks, feedback: a.feedback, due_at: a.due_at, submitted: !!a.sub_id });
  }
  for (const q of db.prepare(`SELECT q.id, q.title, q.due_at, (SELECT COALESCE(SUM(marks),0) FROM quiz_questions WHERE quiz_id = q.id) AS total, t.score, t.submitted_at
      FROM quizzes q LEFT JOIN quiz_attempts t ON t.quiz_id = q.id AND t.student_id = ? WHERE q.course_id = ? ORDER BY q.due_at`).all(studentId, courseId)) {
    items.push({ type: 'Quiz', title: q.title, total: q.total, marks: q.submitted_at ? q.score : null, due_at: q.due_at, submitted: !!q.submitted_at });
  }
  for (const g of db.prepare(`SELECT g.id, g.topic, g.total_marks, g.due_at, p.marks, p.feedback, p.id AS post_id FROM gdbs g
      LEFT JOIN gdb_posts p ON p.gdb_id = g.id AND p.student_id = ? WHERE g.course_id = ? ORDER BY g.due_at`).all(studentId, courseId)) {
    items.push({ type: 'GDB', title: g.topic, total: g.total_marks, marks: g.marks, feedback: g.feedback, due_at: g.due_at, submitted: !!g.post_id });
  }
  const now = new Date().toISOString();
  // Closed items with no submission count as zero, as on the VU grade book.
  for (const i of items) if (i.marks == null && !i.submitted && i.due_at < now) i.marks = 0;
  const graded = items.filter((i) => i.marks != null);
  const obtained = graded.reduce((s, i) => s + i.marks, 0);
  const possible = graded.reduce((s, i) => s + i.total, 0);
  return { items, obtained, possible };
}

function lessonProgress(courseId, userId) {
  const total = db.prepare('SELECT COUNT(*) n FROM lessons WHERE course_id = ?').get(courseId).n;
  const seen = db.prepare('SELECT COUNT(*) n FROM lesson_views v JOIN lessons l ON l.id = v.lesson_id WHERE l.course_id = ? AND v.user_id = ?').get(courseId, userId).n;
  return { total, seen, pct: total ? Math.round((seen / total) * 100) : 0 };
}

module.exports = { getCourse, canView, canManage, studentTodo, gradebook, lessonProgress };
