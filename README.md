# Times University Multan LMS

A Learning Management System modelled on the Virtual University of Pakistan (VU) LMS.

## Features

**Students**
- Dashboard with an activities list (assignments, quizzes and GDBs due), course cards with lesson progress and marks, course announcements and the university notice board
- Activities calendar
- Course pages with tabs: Overview, Lessons, Announcements, Assignments, Quizzes, GDB, MDB, Grade Book
- Lessons with embedded YouTube/Vimeo video lectures and downloadable handouts; viewed lessons are tracked
- Assignments: download the assignment file, upload a solution, replace it until the due date, see marks and feedback, download the solution file after the due date
- Quizzes: one timed attempt, answers save automatically, auto-submit when time runs out, result and answer review shown after the quiz closes
- GDB (Graded Discussion Board): a single post that cannot be edited; classmates' posts are visible only after the GDB closes
- MDB (Moderated Discussion Board): questions and replies appear after the instructor approves them
- Grade book with every activity; missed activities count as zero after their due date

**Instructors**
- Dashboard with counts of assignments and GDB posts to grade and MDB posts to moderate
- Add and edit lessons (video link, handout, notes), course overview and announcements
- Create assignments, download submissions, enter marks and feedback, upload a solution
- Create quizzes with multiple choice questions and see every student's result
- Create and grade GDBs; approve, reject, pin and answer MDB posts
- Class grade book with CSV download, and a student roster with lesson progress

**Administrators**
- Create users one at a time or import many from CSV, reset passwords, disable accounts
- Semesters, courses, assigning instructors, and enrolling students by pasting their IDs
- University notice board, and the public pages linked from the login page (Datesheet, Student Handbook, Contact Us, Help, Forgot Password)

## Running it

Requires Node.js 20 or newer.

```bash
npm install
npm run seed        # creates the admin account (admin / admin12345 unless ADMIN_USERNAME / ADMIN_PASSWORD are set)
npm run demo        # optional: adds demo courses, instructors and students
npm start           # http://localhost:3000
```

Demo logins after `npm run demo`: instructors `dr.ahmed` / `teacher123`, students `bc260400001` to `bc260400005` / `student123`.

### Settings (environment variables)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Web server port |
| `SESSION_SECRET` | random, saved in `DATA_DIR` | Secret for login cookies; generated once and kept, so logins survive restarts |
| `COOKIE_SECURE` | off | Set to `1` when served over HTTPS |
| `DATA_DIR` | `./data` | Where the SQLite database and uploaded files are kept. Back this folder up. |
| `ADMIN_PASSWORD` | `admin12345` | Password of the first admin account, used only when it is created |
| `UNI_NAME` | `Times University Multan` | Name shown in the header |
| `MAX_UPLOAD_MB` | `20` | Largest file a user can upload |

All dates are entered and shown in Pakistan Standard Time.

## Putting it online (free Ubuntu server)

`deploy/setup-server.sh` installs everything on a fresh Ubuntu server (for example a free Oracle Cloud instance): Node.js, the LMS as a service that restarts by itself, and Caddy for HTTPS. Paste this as the instance's cloud-init script, or run it as root:

```bash
#!/bin/bash
export ADMIN_PASSWORD='choose-a-strong-password'
curl -fsSL https://raw.githubusercontent.com/ansarshahhashmi/wban/master/deploy/setup-server.sh | bash
```

The LMS is then at `https://<public-ip-with-dashes>.sslip.io` (for example `https://152-67-10-20.sslip.io`), or at `$DOMAIN` if that is set. Run the same command again to update to the newest code; data in `/var/lib/lms` is kept. The cloud firewall must allow ports 80 and 443.

## Tests

```bash
npm test
```

The end-to-end tests start the app on a temporary database and go through the student, instructor and admin flows.

## Code layout

- `src/server.js` app setup, sessions, security headers
- `src/db.js` database schema (SQLite)
- `src/routes/` login and profile, dashboard, course pages, admin, file downloads
- `views/` page templates (EJS), `public/` stylesheet and browser script
