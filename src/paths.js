const path = require('path');
const fs = require('fs');

// Where the database and uploaded files live. On Railway the attached volume's
// mount path is used automatically, so nothing needs to be set there.
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

module.exports = { DATA_DIR };
