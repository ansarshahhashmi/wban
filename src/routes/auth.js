const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { flash, requireLogin } = require('../util');

const router = express.Router();

// Simple in-memory brute-force guard: 10 failures per username+IP per 15 minutes.
const failures = new Map();
function tooMany(key) {
  const f = failures.get(key);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60e3) { failures.delete(key); return false; }
  return f.count >= 10;
}
function recordFailure(key) {
  const f = failures.get(key);
  if (!f || Date.now() - f.first > 15 * 60e3) failures.set(key, { count: 1, first: Date.now() });
  else f.count++;
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { title: 'Login', next: req.query.next || '' });
});

router.post('/login', (req, res, next) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const key = username + '|' + req.ip;
  const back = (msg) => { flash(req, 'error', msg); res.redirect('/login'); };
  if (tooMany(key)) return back('Too many failed attempts. Try again in 15 minutes.');
  const u = db.prepare('SELECT * FROM users WHERE lower(username) = ? AND active = 1').get(username);
  if (!u || !bcrypt.compareSync(password, u.password_hash)) {
    recordFailure(key);
    return back('Invalid Student ID / username or password.');
  }
  failures.delete(key);
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = u.id;
    const dest = String(req.body.next || '');
    res.redirect(dest.startsWith('/') && !dest.startsWith('//') ? dest : '/');
  });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

router.get('/profile', requireLogin, (req, res) => {
  res.render('profile', { title: 'My Profile' });
});

router.post('/profile/password', requireLogin, (req, res) => {
  const { current, password, confirm } = req.body;
  const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(String(current || ''), u.password_hash)) flash(req, 'error', 'Your current password is wrong.');
  else if (String(password || '').length < 8) flash(req, 'error', 'The new password must be at least 8 characters.');
  else if (password !== confirm) flash(req, 'error', 'The new passwords do not match.');
  else {
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), req.user.id);
    flash(req, 'success', 'Password changed.');
  }
  res.redirect('/profile');
});

router.post('/profile/email', requireLogin, (req, res) => {
  const email = String(req.body.email || '').trim();
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) flash(req, 'error', 'That email address does not look right.');
  else {
    db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email || null, req.user.id);
    flash(req, 'success', 'Email updated.');
  }
  res.redirect('/profile');
});

module.exports = router;
