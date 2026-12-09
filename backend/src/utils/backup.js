const path = require('path');
const fs = require('fs');
const os = require('os');
const AdmZip = require('adm-zip');
const { getDb } = require('../db/connection');
const { getBackupsDir, getUploadsDir } = require('./appPaths');
const { logAudit } = require('./audit');

function getSettingValue(db, key, fallback = '') {
  try {
    const r = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key);
    return r ? r.value : fallback;
  } catch {
    return fallback;
  }
}

function setSettingValue(db, key, value) {
  try {
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now', 'localtime'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now', 'localtime')`
    ).run(key, String(value));
  } catch {
    // ignore if called on partial db
  }
}

function addDirectoryToZip(zip, diskDir, zipPrefix) {
  if (!fs.existsSync(diskDir)) return;
  const entries = fs.readdirSync(diskDir, { withFileTypes: true });
  for (const ent of entries) {
    const full = path.join(diskDir, ent.name);
    const rel = path.posix.join(zipPrefix, ent.name);
    if (ent.isDirectory()) {
      addDirectoryToZip(zip, full, rel);
    } else if (ent.isFile()) {
      zip.addLocalFile(full, path.posix.dirname(rel));
    }
  }
}

function pruneOldBackups(dir, keepCount = 30) {
  if (!fs.existsSync(dir) || keepCount <= 0) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('kc-backup-') && (f.endsWith('.zip') || f.endsWith('.db')))
    .map((f) => {
      const p = path.join(dir, f);
      return { name: f, path: p, mtime: fs.statSync(p).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  const removed = [];
  for (let i = keepCount; i < files.length; i += 1) {
    try {
      fs.unlinkSync(files[i].path);
      removed.push(files[i].name);
    } catch {
      // ignore unlink error
    }
  }
  return removed;
}

/**
 * Creates a full backup zip (SQLite online backup API `.db` + `uploads/`)
 * inside `backups/`, keeps newest `keepCount` (default 30), and copies to
 * optional secondary backup folder (USB / synced cloud folder).
 */
async function createBackupSnapshot(db = getDb(), options = {}) {
  const reason = String(options.reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, '');
  const keepCount = Number(options.keepCount ?? 30);
  const backupsDir = options.backupsDir || getBackupsDir();
  const uploadsDir = options.uploadsDir || getUploadsDir();
  const extraDir =
    options.secondaryDir !== undefined
      ? String(options.secondaryDir || '').trim()
      : getSettingValue(db, 'secondary_backup_dir', '').trim();

  fs.mkdirSync(backupsDir, { recursive: true });
  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;

  const tmpDb = path.join(os.tmpdir(), `kc-online-${stamp}-${Math.random().toString(36).slice(2, 7)}.db`);
  const zipName = `kc-backup-${stamp}-${reason || 'manual'}.zip`;
  const zipPath = path.join(backupsDir, zipName);

  try {
    await db.backup(tmpDb);

    const zip = new AdmZip();
    zip.addLocalFile(tmpDb, '', 'krishna_collection.db');
    addDirectoryToZip(zip, uploadsDir, 'uploads');
    zip.writeZip(zipPath);

    pruneOldBackups(backupsDir, keepCount);

    let secondaryCopiedTo = '';
    if (extraDir) {
      try {
        fs.mkdirSync(extraDir, { recursive: true });
        const dest = path.join(extraDir, zipName);
        fs.copyFileSync(zipPath, dest);
        pruneOldBackups(extraDir, keepCount);
        secondaryCopiedTo = dest;
      } catch (err) {
        console.error('[Secondary Backup Error]', err.message);
      }
    }

    const iso = now.toISOString();
    setSettingValue(db, 'last_backup_at', iso);
    setSettingValue(db, 'last_backup_file', zipName);

    if (options.actor) {
      logAudit(db, {
        actor: options.actor,
        action: 'backup_created',
        entityType: 'backup',
        entityId: zipName,
        details: { reason, secondaryCopiedTo },
      });
    }

    return {
      fileName: zipName,
      filePath: zipPath,
      secondaryCopiedTo,
      createdAt: iso,
      sizeBytes: fs.statSync(zipPath).size,
    };
  } finally {
    if (fs.existsSync(tmpDb)) {
      try {
        fs.unlinkSync(tmpDb);
      } catch {
        // ignore temp cleanup errors
      }
    }
  }
}

async function runAutoBackupIfDue(db = getDb()) {
  try {
    const lastIso = getSettingValue(db, 'last_backup_at', '');
    const today = new Date().toISOString().slice(0, 10);
    if (!lastIso || lastIso.slice(0, 10) < today) {
      return await createBackupSnapshot(db, { reason: 'daily' });
    }
    return null;
  } catch (err) {
    console.error('[Daily Backup Error]', err.message);
    return null;
  }
}

function startDailyBackupScheduler(db = getDb()) {
  runAutoBackupIfDue(db).catch(() => {});
  const timer = setInterval(() => {
    runAutoBackupIfDue(db).catch(() => {});
  }, 6 * 60 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}

function listBackups(backupsDir = getBackupsDir()) {
  if (!fs.existsSync(backupsDir)) return [];
  return fs
    .readdirSync(backupsDir)
    .filter((f) => f.startsWith('kc-backup-') && (f.endsWith('.zip') || f.endsWith('.db')))
    .map((f) => {
      const p = path.join(backupsDir, f);
      const st = fs.statSync(p);
      return {
        fileName: f,
        filePath: p,
        sizeBytes: st.size,
        createdAt: st.mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

module.exports = {
  createBackupSnapshot,
  runAutoBackupIfDue,
  startDailyBackupScheduler,
  listBackups,
  pruneOldBackups,
};
