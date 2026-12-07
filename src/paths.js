const path = require('path');
const fs = require('fs');

// Where the database and uploaded files live.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

module.exports = { DATA_DIR };
