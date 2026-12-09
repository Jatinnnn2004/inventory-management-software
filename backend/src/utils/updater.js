const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// Ed25519 signature & hash verification utilities (use AdmZip from backend node_modules)
const AdmZip = require(path.join(__dirname, '..', '..', 'node_modules', 'adm-zip'));
const { getUpdatePublicKey } = require('./updatePublicKey');

function compareSemver(a, b) {
  const pa = String(a || '0.0.0')
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0.0.0')
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function verifyUpdatePackage(zipBuffer, options = {}) {
  const {
    currentVersion = '1.0.0',
    allowDowngrade = false,
    publicKeyPem = getUpdatePublicKey(),
  } = options;

  let zip;
  try {
    zip = new AdmZip(zipBuffer);
  } catch {
    throw Object.assign(new Error('Uploaded file is not a valid .kcupdate ZIP package'), { status: 400 });
  }

  const manifestEntry = zip.getEntry('manifest.json');
  const sigEntry = zip.getEntry('signature.sig');
  if (!manifestEntry) {
    throw Object.assign(new Error('Update package is missing manifest.json'), { status: 400 });
  }
  if (!sigEntry) {
    throw Object.assign(new Error('Unsigned update package rejected (missing signature.sig)'), { status: 400 });
  }

  const manifestBytes = manifestEntry.getData();
  const signatureBytes = sigEntry.getData();

  let sigOk = false;
  try {
    sigOk = crypto.verify(null, manifestBytes, publicKeyPem, signatureBytes);
  } catch {
    sigOk = false;
  }
  if (!sigOk) {
    throw Object.assign(
      new Error('Update signature verification failed (package may be tampered or untrusted)'),
      { status: 400 }
    );
  }

  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString('utf8'));
  } catch {
    throw Object.assign(new Error('manifest.json is not valid JSON'), { status: 400 });
  }

  if (!manifest.version || !manifest.files || typeof manifest.files !== 'object') {
    throw Object.assign(new Error('manifest.json is incomplete (missing version or files map)'), { status: 400 });
  }

  if (manifest.requiresFullInstaller) {
    throw Object.assign(
      new Error(
        'This update requires the full Windows installer (.exe) because it updates native modules or Node.js runtime.'
      ),
      { status: 400, requiresFullInstaller: true }
    );
  }

  const isDowngrade = compareSemver(manifest.version, currentVersion) < 0;
  if (isDowngrade && !allowDowngrade) {
    throw Object.assign(
      new Error(
        `Downgrade refused: package version ${manifest.version} is older than installed ${currentVersion}. Confirm downgrade to override.`
      ),
      { status: 400, isDowngrade: true }
    );
  }

  if (manifest.minVersion && compareSemver(currentVersion, manifest.minVersion) < 0) {
    throw Object.assign(
      new Error(
        `Current version ${currentVersion} is below required minimum version ${manifest.minVersion}. Use the full installer.`
      ),
      { status: 400 }
    );
  }

  // Verify SHA-256 hash of every declared file
  for (const [relPath, expectedHash] of Object.entries(manifest.files)) {
    const cleanRel = String(relPath).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.includes('..')) {
      throw Object.assign(new Error(`Unsafe file path in manifest: ${relPath}`), { status: 400 });
    }
    const entry = zip.getEntry(`files/${cleanRel}`) || zip.getEntry(cleanRel);
    if (!entry || entry.isDirectory) {
      throw Object.assign(new Error(`Missing file in update archive: ${cleanRel}`), { status: 400 });
    }
    const actualHash = crypto.createHash('sha256').update(entry.getData()).digest('hex');
    if (actualHash !== expectedHash) {
      throw Object.assign(
        new Error(`SHA-256 hash mismatch for ${cleanRel} (corrupted or tampered file)`),
        { status: 400 }
      );
    }
  }

  return { valid: true, manifest, isDowngrade, zip };
}

function copyDirRecursiveSync(srcDir, dstDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git' || ent.name === 'data') continue;
    const src = path.join(srcDir, ent.name);
    const dst = path.join(dstDir, ent.name);
    if (ent.isDirectory()) copyDirRecursiveSync(src, dst);
    else if (ent.isFile()) fs.copyFileSync(src, dst);
  }
}

function pruneVersionSnapshots(versionsDir, keepCount = 3) {
  if (!fs.existsSync(versionsDir)) return;
  const dirs = fs
    .readdirSync(versionsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('v-'))
    .map((d) => {
      const p = path.join(versionsDir, d.name);
      return { name: d.name, path: p, mtime: fs.statSync(p).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);

  for (let i = keepCount; i < dirs.length; i += 1) {
    fs.rmSync(dirs[i].path, { recursive: true, force: true });
  }
}

function snapshotAppVersion(appRootDir, versionsDir, versionLabel = '1.0.0') {
  fs.mkdirSync(versionsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const snapDir = path.join(versionsDir, `v-${versionLabel}-${stamp}`);
  fs.mkdirSync(snapDir, { recursive: true });

  for (const rel of ['package.json', 'backend/package.json', 'backend/src', 'frontend/dist', 'clients']) {
    const src = path.join(appRootDir, rel);
    const dst = path.join(snapDir, rel);
    if (!fs.existsSync(src)) continue;
    const st = fs.statSync(src);
    if (st.isDirectory()) copyDirRecursiveSync(src, dst);
    else {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
  pruneVersionSnapshots(versionsDir, 3);
  return snapDir;
}

function listVersionSnapshots(versionsDir) {
  if (!fs.existsSync(versionsDir)) return [];
  return fs
    .readdirSync(versionsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('v-'))
    .map((d) => {
      const p = path.join(versionsDir, d.name);
      return {
        id: d.name,
        path: p,
        createdAt: fs.statSync(p).mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

function applyDirectoryOverlay(srcDir, appRootDir) {
  for (const ent of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, ent.name);
    const dst = path.join(appRootDir, ent.name);
    if (ent.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      applyDirectoryOverlay(src, dst);
    } else if (ent.isFile()) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
}

async function applyStagedUpdateWithHealthRollback({
  appRootDir,
  stagingDir,
  snapshotDir,
  healthUrl,
  timeoutMs = 30000,
  pollIntervalMs = 1000,
  serviceStopFn = async () => {},
  serviceStartFn = async () => {},
  fetchHealthFn = async (url) => {
    const res = await fetch(url);
    return res.ok;
  },
}) {
  await serviceStopFn();
  try {
    applyDirectoryOverlay(stagingDir, appRootDir);
    await serviceStartFn();

    const deadline = Date.now() + timeoutMs;
    let healthy = false;
    while (Date.now() <= deadline) {
      try {
        if (await fetchHealthFn(healthUrl)) {
          healthy = true;
          break;
        }
      } catch {
        // retry until timeout
      }
      if (Date.now() >= deadline) break;
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }

    if (!healthy) {
      throw new Error(`Health check at ${healthUrl} failed within ${timeoutMs}ms`);
    }

    return { ok: true, rolledBack: false };
  } catch (err) {
    // Automatic rollback to pre-update app snapshot
    try {
      await serviceStopFn();
    } catch {
      // ignore stop errors during rollback
    }
    applyDirectoryOverlay(snapshotDir, appRootDir);
    try {
      await serviceStartFn();
    } catch {
      // ignore start error if running headless
    }
    return { ok: false, rolledBack: true, error: err.message };
  }
}

module.exports = {
  compareSemver,
  verifyUpdatePackage,
  snapshotAppVersion,
  listVersionSnapshots,
  applyDirectoryOverlay,
  applyStagedUpdateWithHealthRollback,
};
