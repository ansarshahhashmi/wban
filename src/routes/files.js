const express = require('express');
const path = require('path');
const db = require('../db');
const { requireLogin, parseDate } = require('../util');
const { getCourse, canView, canManage } = require('../access');
const { UPLOAD_DIR } = require('../upload');

const router = express.Router();

function send(res, file, name) {
  res.download(path.join(UPLOAD_DIR, path.basename(file)), name, { dotfiles: 'deny' }, (err) => {
    if (err && !res.headersSent) res.status(404).render('error', { title: 'Not found', message: 'That file is no longer available.' });
  });
}
const denied = (res) => res.status(404).render('error', { title: 'Not found', message: 'File not found.' });

router.get('/files/handout/:id', requireLogin, (req, res) => {
  const l = db.prepare('SELECT * FROM lessons WHERE id = ?').get(req.params.id);
  if (!l || !l.handout_file || !canView(req.user, getCourse(l.course_id))) return denied(res);
  send(res, l.handout_file, l.handout_name);
});

router.get('/files/assignment/:id', requireLogin, (req, res) => {
  const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(req.params.id);
  if (!a || !a.file) return denied(res);
  const c = getCourse(a.course_id);
  if (!canView(req.user, c) || (!canManage(req.user, c) && new Date() < parseDate(a.opens_at))) return denied(res);
  send(res, a.file, a.file_name);
});

// Solutions are released to students only after the due date.
router.get('/files/solution/:id', requireLogin, (req, res) => {
  const a = db.prepare('SELECT * FROM assignments WHERE id = ?').get(req.params.id);
  if (!a || !a.solution_file) return denied(res);
  const c = getCourse(a.course_id);
  if (!canView(req.user, c) || (!canManage(req.user, c) && new Date() < parseDate(a.due_at))) return denied(res);
  send(res, a.solution_file, a.solution_name);
});

router.get('/files/submission/:id', requireLogin, (req, res) => {
  const s = db.prepare('SELECT s.*, a.course_id FROM assignment_submissions s JOIN assignments a ON a.id = s.assignment_id WHERE s.id = ?').get(req.params.id);
  if (!s) return denied(res);
  if (s.student_id !== req.user.id && !canManage(req.user, getCourse(s.course_id))) return denied(res);
  send(res, s.file, s.file_name);
});

module.exports = router;
