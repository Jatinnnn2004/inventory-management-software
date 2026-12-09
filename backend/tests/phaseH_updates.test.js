const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const AdmZip = require('adm-zip');
const { startTestServer } = require('./testHelper');
const { verifyUpdatePackage, applyStagedUpdateWithHealthRollback } = require('../src/utils/updater');

test('Phase H (Offline Update Package Signing, Verification, Tamper/Downgrade/Health Rollback & Diagnostics)', async (t) => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  // Override embedded public key for server HTTP update tests
  const prevEnvPub = process.env.KC_UPDATE_PUBLIC_KEY;
  process.env.KC_UPDATE_PUBLIC_KEY = publicKey;
  t.after(() => {
    if (prevEnvPub === undefined) delete process.env.KC_UPDATE_PUBLIC_KEY;
    else process.env.KC_UPDATE_PUBLIC_KEY = prevEnvPub;
  });

  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'admin123' },
    })
  ).data.token;

  function makeSignedUpdate({ version = '1.0.1', minVersion = '1.0.0', requiresFullInstaller = false, content = 'updated-v101', stripSig = false, tamperFile = false }) {
    const fileBuf = Buffer.from(content, 'utf8');
    const manifest = {
      version,
      minVersion,
      requiresFullInstaller,
      buildDate: new Date().toISOString(),
      changelog: `Release v${version}`,
      files: {
        'backend/src/versionMarker.txt': crypto.createHash('sha256').update(fileBuf).digest('hex'),
      },
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
    const sig = crypto.sign(null, manifestBytes, privateKey);

    const zip = new AdmZip();
    zip.addFile('manifest.json', manifestBytes);
    if (!stripSig) zip.addFile('signature.sig', sig);
    zip.addFile(
      'files/backend/src/versionMarker.txt',
      tamperFile ? Buffer.from('TAMPERED', 'utf8') : fileBuf
    );
    return zip.toBuffer();
  }

  await t.test('Rejects unsigned, tampered, requiresFullInstaller, and unconfirmed downgrade packages', () => {
    const validBuf = makeSignedUpdate({ version: '1.1.0' });
    assert.equal(verifyUpdatePackage(validBuf, { currentVersion: '1.0.0', publicKeyPem: publicKey }).valid, true);

    const unsignedBuf = makeSignedUpdate({ version: '1.1.0', stripSig: true });
    assert.throws(() => verifyUpdatePackage(unsignedBuf, { currentVersion: '1.0.0', publicKeyPem: publicKey }), /Unsigned/);

    const tamperedBuf = makeSignedUpdate({ version: '1.1.0', tamperFile: true });
    assert.throws(() => verifyUpdatePackage(tamperedBuf, { currentVersion: '1.0.0', publicKeyPem: publicKey }), /hash mismatch/i);

    const fullReqBuf = makeSignedUpdate({ version: '2.0.0', requiresFullInstaller: true });
    assert.throws(() => verifyUpdatePackage(fullReqBuf, { currentVersion: '1.0.0', publicKeyPem: publicKey }), /full Windows installer/i);

    const downgradeBuf = makeSignedUpdate({ version: '0.9.0' });
    assert.throws(() => verifyUpdatePackage(downgradeBuf, { currentVersion: '1.0.0', publicKeyPem: publicKey }), /Downgrade refused/i);
    assert.equal(verifyUpdatePackage(downgradeBuf, { currentVersion: '1.0.0', allowDowngrade: true, publicKeyPem: publicKey }).valid, true);
  });

  await t.test('Forced /api/health failure triggers automatic rollback of app files', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-upd-rb-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    const appRoot = path.join(tmpDir, 'app');
    const snapDir = path.join(tmpDir, 'snapshot');
    const stageDir = path.join(tmpDir, 'staging');
    fs.mkdirSync(path.join(appRoot, 'backend', 'src'), { recursive: true });
    fs.mkdirSync(path.join(snapDir, 'backend', 'src'), { recursive: true });
    fs.mkdirSync(path.join(stageDir, 'backend', 'src'), { recursive: true });

    fs.writeFileSync(path.join(appRoot, 'backend', 'src', 'marker.txt'), 'ORIGINAL_V1');
    fs.writeFileSync(path.join(snapDir, 'backend', 'src', 'marker.txt'), 'ORIGINAL_V1');
    fs.writeFileSync(path.join(stageDir, 'backend', 'src', 'marker.txt'), 'BROKEN_V2');

    const res = await applyStagedUpdateWithHealthRollback({
      appRootDir: appRoot,
      stagingDir: stageDir,
      snapshotDir: snapDir,
      healthUrl: 'http://127.0.0.1:59999/api/health',
      timeoutMs: 250,
      pollIntervalMs: 50,
      fetchHealthFn: async () => false, // simulate failed health check!
    });

    assert.equal(res.ok, false);
    assert.equal(res.rolledBack, true);
    assert.equal(fs.readFileSync(path.join(appRoot, 'backend', 'src', 'marker.txt'), 'utf8'), 'ORIGINAL_V1');
  });

  await t.test('About, Diagnostics ZIP (no DB or JWT secret), Inspect & Apply endpoints', async () => {
    const aboutRes = await srv.request('GET', '/api/updates/about', { token: adminToken });
    assert.equal(aboutRes.status, 200);
    assert.ok(aboutRes.data.version);
    assert.ok(aboutRes.data.dataDir);

    const diagRes = await srv.request('GET', '/api/updates/diagnostics', { token: adminToken });
    assert.equal(diagRes.status, 200);
    const diagZip = new AdmZip(diagRes.data);
    const entryNames = diagZip.getEntries().map((e) => e.entryName);
    assert.ok(entryNames.includes('about.json'));
    assert.ok(entryNames.includes('settings-nonsecret.json'));
    assert.ok(!entryNames.some((n) => n.endsWith('.db')), 'Diagnostics MUST NEVER include database files');
    const settingsText = diagZip.getEntry('settings-nonsecret.json').getData().toString('utf8');
    assert.ok(!settingsText.includes('jwtSecret'), 'Diagnostics MUST NEVER include JWT secret');

    const validBuf = makeSignedUpdate({ version: '1.2.0' });
    const fd = new FormData();
    fd.append('package', new Blob([validBuf]), 'krishna-update-1.2.0.kcupdate');
    fd.append('adminPassword', 'admin123');
    fd.append('dryRun', 'true');
    const applyRes = await fetch(`${srv.baseUrl}/api/updates/apply`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: fd,
    });
    assert.equal(applyRes.status, 200);
    const json = await applyRes.json();
    assert.equal(json.version, '1.2.0');
  });

  await t.test('Windows installer staging script prepares client white-label files & logo.ico cleanly', () => {
    execSync('node scripts/build-installer.js --client krishna-collection --skip-build --skip-compile', {
      cwd: path.join(__dirname, '..', '..'),
      stdio: 'pipe',
    });
    const stageClientDir = path.join(__dirname, '..', '..', 'dist', 'stage', 'krishna-collection', 'client');
    assert.ok(fs.existsSync(path.join(stageClientDir, 'config.json')));
    assert.ok(fs.existsSync(path.join(stageClientDir, 'logo.ico')));
  });
});
