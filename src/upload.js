const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');

const UPLOAD_DIR = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED = new Set(['.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.txt', '.zip', '.rar', '.7z', '.png', '.jpg', '.jpeg', '.c', '.cpp', '.java', '.py', '.html', '.css', '.js', '.sql']);

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: (parseInt(process.env.MAX_UPLOAD_MB, 10) || 20) * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!ALLOWED.has(ext)) {
      const err = new Error(`Files of type ${ext || '(none)'} are not allowed.`);
      err.status = 400; err.expose = true;
      return cb(err);
    }
    cb(null, true);
  },
});

module.exports = { upload, UPLOAD_DIR };
