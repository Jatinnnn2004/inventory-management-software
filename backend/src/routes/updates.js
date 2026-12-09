const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcrypt');
const AdmZip = require('adm-zip');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { logAudit } = require('../utils/audit');
const { createBackupSnapshot } = require('../utils/backup');
const {
  verifyUpdatePackage,
  snapshotAppVersion,
  listVersionSnapshots,
  applyDirectoryOverlay,
} = require('../utils/updater');
const {
  getDataRoot,
  getDbPath,
  getBackupsDir,
  getLogsDir,
  getVersionsDir,
  getAppRootDir,
  getPackageVersion,
  readRuntimeConfig,
} = require('../utils/appPaths');
const { getSettingsMap } = require('./settings');

const router = express.Router();
const uploadUpdate = multer({ storage: multer.memoryStorage(), limits: { fileSize: 150 * 1024 * 1024 } });

function verifyAdminPassword(db, password) {
  if (!password) {
    throw Object.assign(new Error('Admin password is required'), { status: 403 });
  }
  const admins = db
    .prepare(`SELECT id, password_hash FROM users WHERE role = 'admin' AND is_active = 1 AND deleted_at IS NULL`)
    .all();
  const ok = admins.some((a) => bcrypt.compareSync(String(password), a.password_hash));
  if (!ok) {
    throw Object.assign(new Error('Invalid admin password'), { status: 403 });
  }
}

router.get('/about', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  const dbPath = getDbPath();
  let dbSizeBytes = 0;
  try {
    if (dbPath !== ':memory:' && fs.existsSync(dbPath)) {
      dbSizeBytes = fs.statSync(dbPath).size;
    }
  } catch {
    dbSizeBytes = 0;
  }

  let buildDate = '';
  try {
    const pkgStat = fs.statSync(path.join(getAppRootDir(), 'package.json'));
    buildDate = pkgStat.mtime.toISOString();
  } catch {
    buildDate = new Date().toISOString();
  }

  const runtimeCfg = readRuntimeConfig() || {};
  res.json({
    version: getPackageVersion(),
    buildDate,
    dataDir: getDataRoot(),
    dbPath,
    dbSizeBytes,
    backupsDir: getBackupsDir(),
    logsDir: getLogsDir(),
    lastBackupAt: settings.last_backup_at || '',
    lastBackupFile: settings.last_backup_file || '',
    secondaryBackupDir: settings.secondary_backup_dir || '',
    allowLan: settings.allow_lan_access === 'true' || Boolean(runtimeCfg.allowLan),
    serviceStatus: 'running',
    nodeVersion: process.version,
    platform: process.platform,
    versionsAvailable: listVersionSnapshots(getVersionsDir()),
  });
});

// Export Diagnostics ZIP (logs, versions, non-secret settings; NEVER database, password hashes, OTPs, or JWT_SECRET)
router.get('/diagnostics', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  const redactedKeys = new Set([
    'jwtSecret',
    'admin_phone',
  ]);
  const safeSettings = {};
  for (const [k, v] of Object.entries(settings)) {
    if (!redactedKeys.has(k) && !/secret|password|token|key|otp|hash/i.test(k)) {
      safeSettings[k] = v;
    }
  }

  const aboutPayload = {
    exportedAt: new Date().toISOString(),
    version: getPackageVersion(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    dataDir: getDataRoot(),
    versionsAvailable: listVersionSnapshots(getVersionsDir()).map((v) => ({
      id: v.id,
      createdAt: v.createdAt,
    })),
  };

  const recentAudit = db
    .prepare(
      `SELECT id, actor_username, action, entity_type, entity_id, details_json, created_at
       FROM audit_logs ORDER BY id DESC LIMIT 100`
    )
    .all();

  const zip = new AdmZip();
  zip.addFile('about.json', Buffer.from(JSON.stringify(aboutPayload, null, 2), 'utf8'));
  zip.addFile('settings-nonsecret.json', Buffer.from(JSON.stringify(safeSettings, null, 2), 'utf8'));
  zip.addFile('audit-summary.json', Buffer.from(JSON.stringify(recentAudit, null, 2), 'utf8'));

  const logsDir = getLogsDir();
  if (fs.existsSync(logsDir)) {
    for (const f of fs.readdirSync(logsDir)) {
      const full = path.join(logsDir, f);
      if (fs.statSync(full).isFile() && /\.(log|txt)$/i.test(f)) {
        zip.addLocalFile(full, 'logs');
      }
    }
  }

  const buf = zip.toBuffer();
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="krishna-diagnostics-${new Date().toISOString().slice(0, 10)}.zip"`
  );
  res.send(buf);
});

// Inspect & verify .kcupdate file before applying
router.post('/inspect', authenticate, requireRole('admin'), uploadUpdate.single('package'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Update file (.kcupdate) is required' });
  }
  const currentVersion = getPackageVersion();
  const allowDowngrade = req.body?.confirmDowngrade === 'true' || req.body?.confirmDowngrade === true;
  const { manifest, isDowngrade } = verifyUpdatePackage(req.file.buffer, {
    currentVersion,
    allowDowngrade: true, // return flag to UI so UI can ask confirmation if downgrade
  });
  res.json({
    valid: true,
    currentVersion,
    isDowngrade,
    requiresConfirmDowngrade: isDowngrade && !allowDowngrade,
    manifest: {
      version: manifest.version,
      minVersion: manifest.minVersion,
      requiresFullInstaller: manifest.requiresFullInstaller,
      buildDate: manifest.buildDate,
      changelog: manifest.changelog,
      fileCount: Object.keys(manifest.files || {}).length,
    },
  });
});

// Apply verified .kcupdate (requires admin password, backs up DB + last 3 versions, spawns detached worker)
router.post('/apply', authenticate, requireRole('admin'), uploadUpdate.single('package'), async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Update file (.kcupdate) is required' });
    }
    const db = getDb();
    verifyAdminPassword(db, req.body?.adminPassword);

    const currentVersion = getPackageVersion();
    const allowDowngrade = req.body?.confirmDowngrade === 'true' || req.body?.confirmDowngrade === true;
    const { manifest, zip } = verifyUpdatePackage(req.file.buffer, {
      currentVersion,
      allowDowngrade,
    });

    // 1. Pre-update DB + uploads backup
    await createBackupSnapshot(db, { reason: `pre-update-v${manifest.version}`, actor: req.user });

    // 2. Snapshot current app files (keep last 3 versions)
    const appRootDir = getAppRootDir();
    const versionsDir = getVersionsDir();
    const snapshotDir = snapshotAppVersion(appRootDir, versionsDir, currentVersion);

    // 3. Stage verified files
    const stagingDir = path.join(versionsDir, `staging-${manifest.version}-${Date.now()}`);
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const relPath of Object.keys(manifest.files)) {
      const entry = zip.getEntry(`files/${relPath}`) || zip.getEntry(relPath);
      const dest = path.join(stagingDir, relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, entry.getData());
    }

    logAudit(db, {
      actor: req.user,
      action: 'update_started',
      entityType: 'system',
      entityId: manifest.version,
      details: { fromVersion: currentVersion, toVersion: manifest.version, snapshotDir },
    });

    const dryRun = req.body?.dryRun === 'true' || req.body?.dryRun === true || process.env.NODE_ENV === 'test';
    if (!dryRun) {
      const workerScript = path.join(appRootDir, 'backend', 'scripts', 'updater-worker.js');
      const port = Number(process.env.PORT || readRuntimeConfig()?.port || 5050);
      const child = spawn(
        process.execPath,
        [
          workerScript,
          '--staging',
          stagingDir,
          '--snapshot',
          snapshotDir,
          '--app-root',
          appRootDir,
          '--port',
          String(port),
        ],
        { detached: true, stdio: 'ignore' }
      );
      child.unref();
    }

    res.json({
      message: `Update to v${manifest.version} verified and scheduled.`,
      version: manifest.version,
      snapshotDir,
      stagingDir,
    });
  } catch (err) {
    next(err);
  }
});

// Rollback to one of the last 3 saved app versions
router.post('/rollback', authenticate, requireRole('admin'), (req, res, next) => {
  try {
    const db = getDb();
    verifyAdminPassword(db, req.body?.adminPassword);
    const versionsDir = getVersionsDir();
    const available = listVersionSnapshots(versionsDir);
    const snapshotId = String(req.body?.snapshotId || available[0]?.id || '').trim();
    const targetSnap = available.find((s) => s.id === snapshotId);
    if (!targetSnap) {
      return res.status(404).json({ error: 'No saved version snapshot found to roll back to' });
    }

    const appRootDir = getAppRootDir();
    applyDirectoryOverlay(targetSnap.path, appRootDir);

    logAudit(db, {
      actor: req.user,
      action: 'update_rollback',
      entityType: 'system',
      entityId: snapshotId,
      details: { restoredFrom: targetSnap.path },
    });

    res.json({ message: `Rolled back app files to ${snapshotId}. Restart service/server to activate.` });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
