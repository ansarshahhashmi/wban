const express = require('express');
const db = require('../db');
const { requireRole, flash } = require('../util');

const router = express.Router();

db.exec(`CREATE TABLE IF NOT EXISTS pages (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT ''
);`);
const defaults = [
  ['forgot-password', 'Forgot Password', 'To reset your password, email the IT office from your registered email address with your Student ID, or visit the IT office in person with your student card.'],
  ['datesheet', 'Datesheet', 'The midterm and final exam datesheet will be posted here before each exam period.'],
  ['handbook', 'Student Handbook', 'Rules on attendance, assignments, quizzes, GDBs, plagiarism and grading are listed here.'],
  ['contact', 'Contact Us', 'Times University Multan\nPhone: \nEmail: \nOffice hours: Monday to Friday, 9 AM to 5 PM'],
  ['help', 'Help', 'Sign in with your Student ID and password. Your courses appear on the left. Each course has Lessons, Assignments, Quizzes, GDB, MDB and a Grade Book. Use the MDB to ask your instructor questions.'],
];
const ins = db.prepare('INSERT OR IGNORE INTO pages (slug, title, body) VALUES (?,?,?)');
for (const d of defaults) ins.run(...d);
const SLUGS = defaults.map((d) => d[0]);

// Public notice board, linked from the login page.
router.get('/notices', (req, res) => {
  const notices = db.prepare(`SELECT a.*, u.name AS author FROM announcements a LEFT JOIN users u ON u.id = a.author_id
    WHERE a.course_id IS NULL ORDER BY a.created_at DESC`).all();
  res.render('notices', { title: 'Notice Board', notices });
});

// Public information pages (datesheet, handbook, contact, help, forgot password); admins can edit them.
router.get('/:slug', (req, res, next) => {
  if (!SLUGS.includes(req.params.slug)) return next();
  const page = db.prepare('SELECT * FROM pages WHERE slug = ?').get(req.params.slug);
  res.render('page', { title: page.title, page });
});

router.post('/:slug', requireRole('admin'), (req, res, next) => {
  if (!SLUGS.includes(req.params.slug)) return next();
  db.prepare('UPDATE pages SET title = ?, body = ? WHERE slug = ?')
    .run(String(req.body.title || '').trim() || req.params.slug, String(req.body.body || ''), req.params.slug);
  flash(req, 'success', 'Page saved.');
  res.redirect('/' + req.params.slug);
});

module.exports = router;
