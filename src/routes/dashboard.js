const express = require('express');
const db = require('../db');
const { requireLogin } = require('../util');
const { studentTodo, lessonProgress, gradebook } = require('../access');

const router = express.Router();

router.get('/', requireLogin, (req, res) => {
  const u = req.user;
  if (u.role === 'admin') return res.redirect('/admin');

  const notices = db.prepare(`SELECT a.*, u.name AS author FROM announcements a LEFT JOIN users u ON u.id = a.author_id
    WHERE a.course_id IS NULL ORDER BY a.created_at DESC LIMIT 5`).all();

  if (u.role === 'instructor') {
    const courses = db.prepare(`SELECT c.*, s.name AS semester,
        (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id) AS students,
        (SELECT COUNT(*) FROM assignment_submissions x JOIN assignments a ON a.id = x.assignment_id WHERE a.course_id = c.id AND x.marks IS NULL) AS ungraded_assignments,
        (SELECT COUNT(*) FROM gdb_posts p JOIN gdbs g ON g.id = p.gdb_id WHERE g.course_id = c.id AND p.marks IS NULL) AS ungraded_gdb,
        (SELECT COUNT(*) FROM mdb_threads t WHERE t.course_id = c.id AND t.status = 'pending')
          + (SELECT COUNT(*) FROM mdb_replies r JOIN mdb_threads t ON t.id = r.thread_id WHERE t.course_id = c.id AND r.status = 'pending') AS pending_mdb
      FROM courses c LEFT JOIN semesters s ON s.id = c.semester_id WHERE c.instructor_id = ? ORDER BY c.code`).all(u.id);
    return res.render('dashboard-instructor', { title: 'Dashboard', courses, notices });
  }

  const courses = db.prepare(`SELECT c.*, s.name AS semester, i.name AS instructor_name FROM courses c
      JOIN enrollments e ON e.course_id = c.id LEFT JOIN semesters s ON s.id = c.semester_id LEFT JOIN users i ON i.id = c.instructor_id
      WHERE e.user_id = ? ORDER BY c.code`).all(u.id)
    .map((c) => ({ ...c, progress: lessonProgress(c.id, u.id), grades: gradebook(c.id, u.id) }));
  const courseNews = db.prepare(`SELECT a.*, c.code, c.id AS cid FROM announcements a JOIN courses c ON c.id = a.course_id
      JOIN enrollments e ON e.course_id = c.id AND e.user_id = ? ORDER BY a.created_at DESC LIMIT 6`).all(u.id);
  res.render('dashboard-student', { title: 'Dashboard', courses, notices, courseNews, todo: studentTodo(u.id) });
});

router.get('/notices', requireLogin, (req, res) => {
  const notices = db.prepare(`SELECT a.*, u.name AS author FROM announcements a LEFT JOIN users u ON u.id = a.author_id
    WHERE a.course_id IS NULL ORDER BY a.created_at DESC`).all();
  res.render('notices', { title: 'Notice Board', notices });
});

router.get('/calendar', requireLogin, (req, res) => {
  if (req.user.role !== 'student') return res.redirect('/');
  res.render('calendar', { title: 'Activities Calendar', todo: studentTodo(req.user.id) });
});

module.exports = router;
