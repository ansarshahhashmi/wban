// Usage:
//   node src/seed.js            create the first admin account (if none exists)
//   node src/seed.js --demo     also add demo semester, courses, instructors, students and content
const bcrypt = require('bcryptjs');
const db = require('./db');

const hash = (p) => bcrypt.hashSync(p, 10);
const iso = (days, hours = 0) => new Date(Date.now() + days * 86400e3 + hours * 3600e3).toISOString();

function user(username, name, role, password, extra = {}) {
  const found = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (found) return found.id;
  return db.prepare('INSERT INTO users (username, password_hash, name, role, email, program) VALUES (?,?,?,?,?,?)')
    .run(username, hash(password), name, role, extra.email || null, extra.program || null).lastInsertRowid;
}

if (!db.prepare("SELECT 1 FROM users WHERE role = 'admin'").get()) {
  const pw = process.env.ADMIN_PASSWORD || 'admin12345';
  user(process.env.ADMIN_USERNAME || 'admin', 'System Administrator', 'admin', pw);
  console.log(`Admin created: username "${process.env.ADMIN_USERNAME || 'admin'}", password "${pw}". Change it after first login.`);
}

if (process.argv.includes('--demo')) {
  db.transaction(() => {
    let sem = db.prepare("SELECT id FROM semesters WHERE name = 'Fall 2026'").get();
    if (!sem) {
      db.prepare('UPDATE semesters SET is_current = 0').run();
      sem = { id: db.prepare("INSERT INTO semesters (name, is_current) VALUES ('Fall 2026', 1)").run().lastInsertRowid };
    }
    const t1 = user('dr.ahmed', 'Dr. Ahmed Khan', 'instructor', 'teacher123', { email: 'ahmed.khan@example.edu.pk' });
    const t2 = user('ms.sana', 'Ms. Sana Iqbal', 'instructor', 'teacher123', { email: 'sana.iqbal@example.edu.pk' });
    const students = [
      ['bc260400001', 'Ali Raza'], ['bc260400002', 'Ayesha Malik'], ['bc260400003', 'Hamza Tariq'],
      ['bc260400004', 'Fatima Noor'], ['bc260400005', 'Usman Ghani'],
    ].map(([id, name]) => user(id, name, 'student', 'student123', { program: 'BS Computer Science' }));

    const course = (code, title, teacher, desc) => {
      const f = db.prepare('SELECT id FROM courses WHERE code = ? AND semester_id = ?').get(code, sem.id);
      if (f) return f.id;
      const id = db.prepare('INSERT INTO courses (code, title, credit_hours, description, semester_id, instructor_id) VALUES (?,?,3,?,?,?)').run(code, title, desc, sem.id, teacher).lastInsertRowid;
      for (const s of students) db.prepare('INSERT OR IGNORE INTO enrollments (user_id, course_id) VALUES (?,?)').run(s, id);
      return id;
    };
    const cs101 = course('CS101', 'Introduction to Computing', t1, 'Basics of computers, the internet, problem solving and programming.\n\nGrading: Assignments 10%, Quizzes 5%, GDB 5%, Midterm 30%, Final 50%.');
    const cs201 = course('CS201', 'Introduction to Programming', t1, 'Programming in C++: variables, control structures, functions, arrays, pointers and file handling.');
    const eng201 = course('ENG201', 'Business and Technical English Writing', t2, 'Writing clear letters, memos, reports and proposals.');

    if (!db.prepare('SELECT 1 FROM lessons WHERE course_id = ?').get(cs101)) {
      const L = db.prepare('INSERT INTO lessons (course_id, number, title, video_url, content) VALUES (?,?,?,?,?)');
      L.run(cs101, 1, 'Introduction to Computing', 'https://www.youtube.com/watch?v=O5nskjZ_GoI', 'What a computer is, its parts, and how it processes data.');
      L.run(cs101, 2, 'Evolution of Computing', 'https://www.youtube.com/watch?v=O5nskjZ_GoI', 'From the abacus to modern computers.');
      L.run(cs101, 3, 'World Wide Web', null, 'How the web works: browsers, servers, HTTP and URLs.');
      L.run(cs201, 1, 'What is Programming?', null, 'Algorithms, flowcharts and your first C++ program.');
      L.run(eng201, 1, 'Principles of Clear Writing', null, 'Clarity, conciseness and correctness.');

      const A = db.prepare('INSERT INTO assignments (course_id, title, instructions, total_marks, opens_at, due_at) VALUES (?,?,?,?,?,?)');
      A.run(cs101, 'Assignment No. 1', 'Describe the five generations of computers with one example of each. Submit a Word or PDF file.', 20, iso(-3), iso(4));
      A.run(cs201, 'Assignment No. 1', 'Write a C++ program that prints a multiplication table for a number entered by the user. Submit the .cpp file.', 20, iso(-1), iso(6));
      A.run(eng201, 'Assignment No. 1', 'Write a formal job application letter.', 10, iso(-10), iso(-2));

      const qid = db.prepare('INSERT INTO quizzes (course_id, title, duration_minutes, opens_at, due_at) VALUES (?,?,?,?,?)').run(cs101, 'Quiz No. 1', 10, iso(-1), iso(3)).lastInsertRowid;
      const Q = db.prepare('INSERT INTO quiz_questions (quiz_id, question, options, correct_index, marks) VALUES (?,?,?,?,1)');
      Q.run(qid, 'Which part of the computer is called its brain?', JSON.stringify(['Monitor', 'CPU', 'Keyboard', 'Hard disk']), 1);
      Q.run(qid, 'HTTP stands for:', JSON.stringify(['HyperText Transfer Protocol', 'High Transfer Text Protocol', 'Hyperlink Text Transfer Program', 'None of these']), 0);
      Q.run(qid, 'Which of these is an input device?', JSON.stringify(['Printer', 'Speaker', 'Scanner', 'Monitor']), 2);

      db.prepare('INSERT INTO gdbs (course_id, topic, description, total_marks, opens_at, due_at) VALUES (?,?,?,?,?,?)')
        .run(cs101, 'Role of computers in education', 'Discuss how computers have changed education in Pakistan. Give two advantages and one challenge, in 150 to 200 words.', 5, iso(-2), iso(2));

      db.prepare('INSERT INTO announcements (course_id, title, body, author_id) VALUES (?,?,?,?)').run(cs101, 'Welcome to CS101', 'Welcome to the course. Watch Lessons 1 and 2 this week and attempt Quiz No. 1 before the due date.', t1);
      db.prepare('INSERT INTO announcements (course_id, title, body, author_id) VALUES (NULL,?,?,NULL)').run('Fall 2026 semester has started', 'Classes for Fall 2026 have started. Check your enrolled courses and the activities calendar regularly.');
      db.prepare("INSERT INTO mdb_threads (course_id, author_id, title, body, status) VALUES (?,?,?,?, 'approved')").run(cs101, students[0], 'Where can I find the Lesson 1 handout?', 'I watched the video but could not find the handout.');
    }
  })();
  console.log('Demo data added. Instructors: dr.ahmed / teacher123, ms.sana / teacher123. Students: bc260400001 to bc260400005 / student123.');
}
