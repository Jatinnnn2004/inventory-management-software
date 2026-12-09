const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');
const {
  verifyUpdatePackage,
  snapshotAppVersion,
  applyStagedUpdateWithHealthRollback,
} = require('../src/utils/updater');
const { getAppRootDir, getVersionsDir, getLogsDir, getPackageVersion } = require('../src/utils/appPaths');

function logWorker(line) {
  const msg = `[${new Date().toISOString()}] [UPDATER] ${line}\n`;
  try {
    const dir = getLogsDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'updater.log'), msg, 'utf8');
  } catch {
    // ignore log failure
  }
  console.log(msg.trim());
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) out[k] = true;
      else {
        out[k] = next;
        i += 1;
      }
    }
  }
  return out;
}

function runServiceCmd(cmd) {
  if (process.platform !== 'win32') return;
  try {
    execSync(cmd, { stdio: 'ignore', timeout: 20000 });
  } catch (err) {
    logWorker(`Service command (${cmd}) warning: ${err.message}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const stagingDir = args.staging ? path.resolve(args.staging) : null;
  const kcupdatePath = args.package ? path.resolve(args.package) : null;
  const appRootDir = path.resolve(args['app-root'] || getAppRootDir());
  const snapshotDir = args.snapshot
    ? path.resolve(args.snapshot)
    : snapshotAppVersion(appRootDir, getVersionsDir(), getPackageVersion());
  const port = Number(args.port || process.env.PORT || 5050);
  const serviceName = String(args.service || 'KrishnaCollection');
  const healthUrl = `http://127.0.0.1:${port}/api/health`;

  let targetStaging = stagingDir;
  if (!targetStaging && kcupdatePath) {
    const buf = fs.readFileSync(kcupdatePath);
    const { zip, manifest } = verifyUpdatePackage(buf, {
      currentVersion: getPackageVersion(),
      allowDowngrade: Boolean(args['allow-downgrade']),
    });
    targetStaging = path.join(getVersionsDir(), `staging-${manifest.version}-${Date.now()}`);
    fs.mkdirSync(targetStaging, { recursive: true });
    for (const relPath of Object.keys(manifest.files)) {
      const entry = zip.getEntry(`files/${relPath}`) || zip.getEntry(relPath);
      const outFile = path.join(targetStaging, relPath);
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      fs.writeFileSync(outFile, entry.getData());
    }
  }

  if (!targetStaging || !fs.existsSync(targetStaging)) {
    throw new Error('No valid --staging directory or --package .kcupdate file supplied');
  }

  logWorker(`Applying update to ${appRootDir} (snapshot=${snapshotDir})`);
  // Brief delay so HTTP response returns cleanly before service restarts
  await new Promise((r) => setTimeout(r, 600));

  const result = await applyStagedUpdateWithHealthRollback({
    appRootDir,
    stagingDir: targetStaging,
    snapshotDir,
    healthUrl,
    timeoutMs: 30000,
    serviceStopFn: async () => {
      logWorker(`Stopping service ${serviceName}...`);
      runServiceCmd(`net stop ${serviceName}`);
    },
    serviceStartFn: async () => {
      logWorker(`Starting service ${serviceName}...`);
      runServiceCmd(`net start ${serviceName}`);
    },
  });

  if (result.ok) {
    logWorker('Update applied and /api/health check passed.');
  } else {
    logWorker(`Update failed (${result.error}); rolled back automatically to ${snapshotDir}.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  logWorker(`Fatal updater error: ${err.message}`);
  process.exit(1);
});
