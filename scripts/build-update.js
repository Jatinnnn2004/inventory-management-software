const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const AdmZip = require(path.join(REPO_ROOT, 'backend', 'node_modules', 'adm-zip'));

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) args[k] = true;
      else {
        args[k] = next;
        i += 1;
      }
    }
  }
  return args;
}

function collectFiles(absDir, relBase, outList) {
  if (!fs.existsSync(absDir)) return;
  for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const full = path.join(absDir, ent.name);
    const rel = path.posix.join(relBase, ent.name);
    if (ent.isDirectory()) collectFiles(full, rel, outList);
    else if (ent.isFile()) outList.push({ full, rel });
  }
}

function resolvePrivateKey(keyArg) {
  if (keyArg && fs.existsSync(keyArg)) return fs.readFileSync(keyArg, 'utf8');
  if (process.env.KC_SIGNING_KEY && process.env.KC_SIGNING_KEY.trim()) {
    const val = process.env.KC_SIGNING_KEY.trim();
    if (fs.existsSync(val)) return fs.readFileSync(val, 'utf8');
    return val.replace(/\\n/g, '\n');
  }
  const defaultPriv = path.join(REPO_ROOT, '.secrets', 'kc-signing-private.pem');
  if (fs.existsSync(defaultPriv)) return fs.readFileSync(defaultPriv, 'utf8');
  throw new Error(
    'Missing signing private key. Set KC_SIGNING_KEY env var or run `npm run gen-signing-key` first.'
  );
}

function buildUpdatePackage(opts = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const version = String(opts.version || pkg.version || '1.0.0');
  const minVersion = String(opts.minVersion || '1.0.0');
  const requiresFullInstaller = Boolean(opts.requiresFullInstaller);
  const changelog = String(opts.changelog || `Krishna Collection v${version} update`);
  const privateKeyPem = opts.privateKeyPem || resolvePrivateKey(opts.key);
  const skipBuild = Boolean(opts.skipBuild);

  if (!skipBuild) {
    execSync('npm --prefix frontend run build', { cwd: REPO_ROOT, stdio: 'inherit' });
  }

  const allFiles = [];
  for (const singleRel of ['package.json', 'backend/package.json']) {
    const full = path.join(REPO_ROOT, singleRel);
    if (fs.existsSync(full)) allFiles.push({ full, rel: singleRel });
  }
  collectFiles(path.join(REPO_ROOT, 'backend', 'src'), 'backend/src', allFiles);
  collectFiles(path.join(REPO_ROOT, 'backend', 'scripts'), 'backend/scripts', allFiles);
  collectFiles(path.join(REPO_ROOT, 'frontend', 'dist'), 'frontend/dist', allFiles);
  collectFiles(path.join(REPO_ROOT, 'clients'), 'clients', allFiles);

  const filesMap = {};
  const zip = new AdmZip();

  for (const item of allFiles) {
    const data = fs.readFileSync(item.full);
    const sha = crypto.createHash('sha256').update(data).digest('hex');
    filesMap[item.rel] = sha;
    zip.addFile(path.posix.join('files', item.rel), data);
  }

  const manifest = {
    version,
    minVersion,
    requiresFullInstaller,
    buildDate: new Date().toISOString(),
    changelog,
    files: filesMap,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  const signatureBytes = crypto.sign(null, manifestBytes, privateKeyPem);

  zip.addFile('manifest.json', manifestBytes);
  zip.addFile('signature.sig', signatureBytes);

  const distDir = path.join(REPO_ROOT, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  const outPath = opts.out
    ? path.resolve(opts.out)
    : path.join(distDir, `krishna-update-${version}.kcupdate`);
  zip.writeZip(outPath);

  return { outPath, manifest };
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const res = buildUpdatePackage({
    version: args.version,
    minVersion: args['min-version'],
    requiresFullInstaller: Boolean(args['requires-full-installer']),
    changelog: args.changelog,
    key: args.key,
    out: args.out,
    skipBuild: Boolean(args['skip-build']),
  });
  console.log(`Built signed offline update: ${res.outPath}`);
  console.log(`Version: ${res.manifest.version} (${Object.keys(res.manifest.files).length} files hashed & signed)`);
}

module.exports = { buildUpdatePackage };
