const path = require('path');
const fs = require('fs');

const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

const { ensureRuntimeEnvironment } = require('./utils/appPaths');
const runtimeCfg = ensureRuntimeEnvironment();

const { getDb } = require('./db/connection');
const { createApp } = require('./app');
const { whatsappService } = require('./services/whatsappService');
const { startDailyBackupScheduler } = require('./utils/backup');
const { appendAppLog } = require('./utils/logger');

const app = createApp();

let allowLan = Boolean(runtimeCfg?.allowLan);
try {
  const row = getDb().prepare(`SELECT value FROM settings WHERE key = 'allow_lan_access'`).get();
  if (row) allowLan = row.value === 'true';
} catch {
  // ignore
}

const PORT = Number(process.env.PORT || runtimeCfg?.port || 5050);
const HOST = process.env.HOST || (allowLan ? '0.0.0.0' : '127.0.0.1');

const server = app.listen(PORT, HOST, () => {
  const msg = `Krishna Collection server listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT} (bind=${HOST})`;
  console.log(msg);
  appendAppLog('INFO', msg);

  // Start daily SQLite online backup + uploads archive scheduler
  startDailyBackupScheduler(getDb());

  // Auto-resume LocalAuth session if previously paired (non-blocking)
  if (
    process.env.DISABLE_WHATSAPP_AUTOINIT !== 'true' &&
    (process.env.WHATSAPP_AUTO_INIT === 'true' || whatsappService.hasSavedSession())
  ) {
    whatsappService.init().catch(() => {});
  }
});

async function shutdown() {
  appendAppLog('INFO', 'Shutting down Krishna Collection server');
  try {
    await whatsappService.destroyKeepSession();
  } catch {
    // ignore cleanup error
  }
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
