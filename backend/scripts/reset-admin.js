#!/usr/bin/env node
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const { getDb } = require('../src/db/connection');
const { runMigrations } = require('../src/db/migrations');
const { logAudit } = require('../src/utils/audit');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--user' && argv[i + 1]) {
      args.user = argv[i + 1];
      i += 1;
    } else if (argv[i] === '--password' && argv[i + 1]) {
      args.password = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

const { user = 'admin', password } = parseArgs(process.argv.slice(2));

if (!password || String(password).length < 8) {
  console.error('Usage: npm run reset-admin -- --user admin --password <new_password_min_8_chars>');
  process.exit(1);
}

const db = getDb();
runMigrations(db);

const target = db
  .prepare(`SELECT * FROM users WHERE username = ? AND deleted_at IS NULL`)
  .get(String(user).trim().toLowerCase());

if (!target) {
  console.error(`User "${user}" not found.`);
  process.exit(1);
}

const hash = bcrypt.hashSync(String(password), 10);
db.transaction(() => {
  db.prepare(
    `UPDATE users SET password_hash = ?, must_change_password = 0, token_version = token_version + 1, updated_at = datetime('now', 'localtime') WHERE id = ?`
  ).run(hash, target.id);

  logAudit(db, {
    actor: { id: target.id, username: 'cli-script', role: 'system' },
    action: 'cli_password_reset',
    entityType: 'user',
    entityId: target.id,
    details: { targetUsername: target.username },
  });
})();

console.log(`Password reset successfully for "${target.username}". All existing sessions invalidated.`);
