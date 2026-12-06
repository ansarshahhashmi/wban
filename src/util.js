const crypto = require('crypto');
const session = require('express-session');
const db = require('./db');

const TZ = process.env.TZ_DISPLAY || 'Asia/Karachi';
const TZ_OFFSET = process.env.TZ_OFFSET || '+05:00'; // Pakistan has no DST

// All timestamps are stored as UTC ISO strings. SQLite's datetime('now') gives
// "YYYY-MM-DD HH:MM:SS" in UTC, so accept that too.
function parseDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  const s = String(v);
  return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z');
}

function fmt(v, withTime = true) {
  const d = parseDate(v);
  if (!d || isNaN(d)) return '';
  const opts = { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' };
  if (withTime) Object.assign(opts, { hour: '2-digit', minute: '2-digit', hour12: true });
  return d.toLocaleString('en-GB', opts);
}

// <input type="datetime-local"> values are Pakistan local time.
function fromLocalInput(v) {
  if (!v) return null;
  const d = new Date(`${v.length === 16 ? v + ':00' : v}${TZ_OFFSET}`);
  return isNaN(d) ? null : d.toISOString();
}

function toLocalInput(v) {
  const d = parseDate(v);
  if (!d || isNaN(d)) return '';
  const sign = TZ_OFFSET[0] === '-' ? -1 : 1;
  const [h, m] = TZ_OFFSET.slice(1).split(':').map(Number);
  const local = new Date(d.getTime() + sign * (h * 60 + m) * 60000);
  return local.toISOString().slice(0, 16);
}

function status(opensAt, dueAt, now = new Date()) {
  if (now < parseDate(opensAt)) return 'upcoming';
  if (now > parseDate(dueAt)) return 'closed';
  return 'open';
}

class SqliteStore extends session.Store {
  constructor() {
    super();
    this.getStmt = db.prepare('SELECT data, expires FROM sessions WHERE sid = ?');
    this.setStmt = db.prepare('INSERT OR REPLACE INTO sessions (sid, data, expires) VALUES (?, ?, ?)');
    this.delStmt = db.prepare('DELETE FROM sessions WHERE sid = ?');
    setInterval(() => db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()), 3600e3).unref();
  }
  get(sid, cb) {
    try {
      const row = this.getStmt.get(sid);
      if (!row || row.expires < Date.now()) return cb(null, null);
      cb(null, JSON.parse(row.data));
    } catch (e) { cb(e); }
  }
  set(sid, sess, cb) {
    try {
      const exp = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 86400e3;
      this.setStmt.run(sid, JSON.stringify(sess), exp);
      cb && cb(null);
    } catch (e) { cb && cb(e); }
  }
  destroy(sid, cb) {
    try { this.delStmt.run(sid); cb && cb(null); } catch (e) { cb && cb(e); }
  }
  touch(sid, sess, cb) { this.set(sid, sess, cb); }
}

function csrf(req, res, next) {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  if (req.method === 'POST') {
    // Multipart forms (file uploads) are parsed later by multer, so they carry the token in the URL.
    const token = (req.body && req.body._csrf) || req.query._csrf || req.get('x-csrf-token');
    if (token !== req.session.csrf) return res.status(403).render('error', { title: 'Session expired', message: 'Your form expired. Go back, reload the page and try again.' });
  }
  next();
}

function flash(req, type, msg) {
  req.session.flash = req.session.flash || [];
  req.session.flash.push({ type, msg });
}

function requireLogin(req, res, next) {
  if (!req.user) return res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/login');
    if (!roles.includes(req.user.role)) return res.status(403).render('error', { title: 'Not allowed', message: 'You do not have access to this page.' });
    next();
  };
}

function num(v, def = 0) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : def;
}

module.exports = { parseDate, fmt, fromLocalInput, toLocalInput, status, SqliteStore, csrf, flash, requireLogin, requireRole, num, TZ };
