const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const BACKEND_ROOT = path.resolve(__dirname, '..', '..');

function isPackagedWindowsMode() {
  if (process.env.KC_DATA_DIR && process.env.KC_DATA_DIR.trim()) return true;
  if (process.env.KC_PACKAGED === 'true') return true;
  if (process.platform === 'win32') {
    const prodRoot = path.join(process.env.ProgramData || 'C:\\ProgramData', 'KrishnaCollection');
    if (fs.existsSync(prodRoot)) return true;
  }
  return false;
}

function getDataRoot() {
  if (process.env.KC_DATA_DIR && process.env.KC_DATA_DIR.trim()) {
    return path.resolve(process.env.KC_DATA_DIR.trim());
  }
  if (isPackagedWindowsMode()) {
    return path.join(process.env.ProgramData || 'C:\\ProgramData', 'KrishnaCollection');
  }
  return BACKEND_ROOT;
}

function getDataSubdir(name) {
  return path.join(getDataRoot(), name);
}

function getDbPath() {
  if (process.env.DB_PATH && process.env.DB_PATH.trim()) {
    return process.env.DB_PATH.trim();
  }
  return path.join(getDataSubdir('data'), 'krishna_collection.db');
}

function getUploadsDir() {
  if (process.env.KC_UPLOADS_DIR && process.env.KC_UPLOADS_DIR.trim()) {
    return path.resolve(process.env.KC_UPLOADS_DIR.trim());
  }
  return getDataSubdir('uploads');
}

function getWhatsappAuthDir() {
  if (process.env.KC_WHATSAPP_AUTH_DIR && process.env.KC_WHATSAPP_AUTH_DIR.trim()) {
    return path.resolve(process.env.KC_WHATSAPP_AUTH_DIR.trim());
  }
  if (isPackagedWindowsMode()) {
    return getDataSubdir('whatsapp-session');
  }
  return path.join(getDataRoot(), 'data', 'wwebjs_auth');
}

function getBackupsDir() {
  if (process.env.KC_BACKUPS_DIR && process.env.KC_BACKUPS_DIR.trim()) {
    return path.resolve(process.env.KC_BACKUPS_DIR.trim());
  }
  return getDataSubdir('backups');
}

function getLogsDir() {
  if (process.env.KC_LOGS_DIR && process.env.KC_LOGS_DIR.trim()) {
    return path.resolve(process.env.KC_LOGS_DIR.trim());
  }
  return getDataSubdir('logs');
}

function getVersionsDir() {
  return getDataSubdir('versions');
}

function getConfigJsonPath() {
  return path.join(getDataRoot(), 'config.json');
}

function getAppRootDir() {
  if (process.env.KC_APP_ROOT && process.env.KC_APP_ROOT.trim()) {
    return path.resolve(process.env.KC_APP_ROOT.trim());
  }
  return REPO_ROOT;
}

function getClientConfigDir() {
  const slug = String(process.env.KC_CLIENT || 'krishna-collection').trim();
  const candidates = [
    path.join(getAppRootDir(), 'client'),
    path.join(getAppRootDir(), 'clients', slug),
    path.join(REPO_ROOT, 'clients', slug),
    path.join(REPO_ROOT, 'clients', 'krishna-collection'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'config.json'))) return dir;
  }
  return null;
}

function loadClientConfig() {
  const dir = getClientConfigDir();
  if (!dir) return null;
  try {
    const raw = fs.readFileSync(path.join(dir, 'config.json'), 'utf8');
    return { ...JSON.parse(raw), _dir: dir };
  } catch {
    return null;
  }
}

function getPackageVersion() {
  try {
    const pkgPath = path.join(getAppRootDir(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '1.0.0';
    }
  } catch {
    // ignore
  }
  try {
    return JSON.parse(fs.readFileSync(path.join(BACKEND_ROOT, 'package.json'), 'utf8')).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function readRuntimeConfig() {
  const cfgPath = getConfigJsonPath();
  try {
    if (fs.existsSync(cfgPath)) {
      return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    }
  } catch {
    // ignore corrupted config and recreate defaults
  }
  return null;
}

function writeRuntimeConfig(patch = {}) {
  const cfgPath = getConfigJsonPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const existing = readRuntimeConfig() || {};
  const merged = { ...existing, ...patch };
  fs.writeFileSync(cfgPath, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

/**
 * Ensures runtime directories (data, uploads, whatsapp-session, backups, logs, versions)
 * exist, generates a persistent random JWT_SECRET in config.json on first boot,
 * and loads JWT_SECRET into process.env when unset.
 */
function ensureRuntimeEnvironment() {
  const dbPath = getDbPath();
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  for (const dir of [getUploadsDir(), getWhatsappAuthDir(), getBackupsDir(), getLogsDir(), getVersionsDir()]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Only create/persist config.json automatically when using a dedicated data dir or packaged mode
  const useConfigFile = isPackagedWindowsMode() || fs.existsSync(getConfigJsonPath());
  let cfg = readRuntimeConfig() || {};
  if (useConfigFile) {
    let dirty = false;
    if (!cfg.jwtSecret) {
      cfg.jwtSecret = crypto.randomBytes(48).toString('hex');
      dirty = true;
    }
    if (!cfg.port) {
      cfg.port = Number(process.env.PORT || 5050);
      dirty = true;
    }
    if (cfg.allowLan === undefined) {
      cfg.allowLan = false;
      dirty = true;
    }
    if (!cfg.createdAt) {
      cfg.createdAt = new Date().toISOString();
      dirty = true;
    }
    if (dirty || !fs.existsSync(getConfigJsonPath())) {
      cfg = writeRuntimeConfig(cfg);
    }
    if (!process.env.JWT_SECRET && cfg.jwtSecret) {
      process.env.JWT_SECRET = cfg.jwtSecret;
    }
  }

  return cfg;
}

module.exports = {
  REPO_ROOT,
  BACKEND_ROOT,
  isPackagedWindowsMode,
  getDataRoot,
  getDbPath,
  getUploadsDir,
  getWhatsappAuthDir,
  getBackupsDir,
  getLogsDir,
  getVersionsDir,
  getConfigJsonPath,
  getAppRootDir,
  getClientConfigDir,
  loadClientConfig,
  getPackageVersion,
  readRuntimeConfig,
  writeRuntimeConfig,
  ensureRuntimeEnvironment,
};
