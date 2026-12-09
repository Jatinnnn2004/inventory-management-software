const path = require('path');
const fs = require('fs');
const { getLogsDir } = require('./appPaths');

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB
const KEEP_FILES = 10;

function rotateIfNeeded(logPath) {
  try {
    if (!fs.existsSync(logPath)) return;
    const { size } = fs.statSync(logPath);
    if (size < MAX_BYTES) return;
    for (let i = KEEP_FILES - 1; i >= 1; i -= 1) {
      const src = `${logPath}.${i}`;
      const dst = `${logPath}.${i + 1}`;
      if (fs.existsSync(src)) {
        if (i + 1 >= KEEP_FILES) fs.unlinkSync(src);
        else fs.renameSync(src, dst);
      }
    }
    fs.renameSync(logPath, `${logPath}.1`);
  } catch {
    // ignore log rotation error
  }
}

function appendAppLog(level, message) {
  try {
    const dir = getLogsDir();
    fs.mkdirSync(dir, { recursive: true });
    const logPath = path.join(dir, 'app.log');
    rotateIfNeeded(logPath);
    const line = `[${new Date().toISOString()}] [${level}] ${message}\n`;
    fs.appendFileSync(logPath, line, 'utf8');
  } catch {
    // ignore file logging failures
  }
}

module.exports = { appendAppLog, rotateIfNeeded };
