const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const db = require('./db');
const fs = require('fs');
const { SqliteStore, csrf, fmt, toLocalInput, status, TZ } = require('./util');
const { DATA_DIR } = require('./paths');

// Keep logins valid across restarts: use SESSION_SECRET if set, otherwise a
// random secret generated once and saved next to the database.
function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const file = path.join(DATA_DIR, 'session-secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    const secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  }
}

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      frameSrc: ["'self'", 'https://www.youtube.com', 'https://www.youtube-nocookie.com', 'https://player.vimeo.com'],
      imgSrc: ["'self'", 'data:', 'https://i.ytimg.com'],
      styleSrc: ["'self'"],
      scriptSrc: ["'self'"],
    },
  },
}));
app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '1d' }));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));

app.use(session({
  store: new SqliteStore(),
  secret: sessionSecret(),
  resave: false,
  saveUninitialized: false,
  name: 'lms.sid',
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === '1' || Boolean(process.env.RAILWAY_ENVIRONMENT_NAME), maxAge: 8 * 3600e3 },
}));

const userById = db.prepare('SELECT id, username, name, email, role, program FROM users WHERE id = ? AND active = 1');
app.use((req, res, next) => {
  req.user = req.session.userId ? userById.get(req.session.userId) : null;
  res.locals.user = req.user;
  res.locals.flash = req.session.flash || [];
  if (req.session.flash) delete req.session.flash;
  res.locals.fmt = fmt;
  res.locals.toLocalInput = toLocalInput;
  res.locals.status = status;
  res.locals.path = req.path;
  res.locals.uniName = process.env.UNI_NAME || 'Times University Multan';
  res.locals.tz = TZ;
  res.locals.title = '';
  // Sidebar course list, like the VU LMS left menu.
  if (req.user) {
    res.locals.myCourses = req.user.role === 'admin'
      ? []
      : req.user.role === 'instructor'
        ? db.prepare('SELECT id, code, title FROM courses WHERE instructor_id = ? ORDER BY code').all(req.user.id)
        : db.prepare('SELECT c.id, c.code, c.title FROM courses c JOIN enrollments e ON e.course_id = c.id WHERE e.user_id = ? ORDER BY c.code').all(req.user.id);
  } else {
    res.locals.myCourses = [];
  }
  next();
});
app.use(csrf);

app.use(require('./routes/auth'));
app.use(require('./routes/dashboard'));
app.use('/courses', require('./routes/course'));
app.use('/admin', require('./routes/admin'));
app.use(require('./routes/files'));
app.use(require('./routes/pages'));

app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'That page does not exist.' }));
app.use((err, req, res, next) => {
  const isUpload = typeof err.code === 'string' && err.code.startsWith('LIMIT_');
  const code = isUpload ? 400 : err.status || 500;
  if (code >= 500) console.error(err);
  const message = err.code === 'LIMIT_FILE_SIZE' ? 'That file is too large.' : isUpload || err.expose ? err.message : 'Something went wrong. Please try again.';
  res.status(code).render('error', { title: 'Error', message });
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`LMS running on http://localhost:${port}`));
}

module.exports = app;
