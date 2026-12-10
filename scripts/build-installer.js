const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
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

/**
 * Packages a 256x256 PNG inside a valid Windows `.ico` container (Vista+ PNG-in-ICO spec).
 */
function pngToIco(pngPath, icoPath) {
  const png = fs.readFileSync(pngPath);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (icon)
  header.writeUInt16LE(1, 4); // image count = 1

  const entry = Buffer.alloc(16);
  entry.writeUInt8(0, 0); // 0 means 256px
  entry.writeUInt8(0, 1); // 0 means 256px
  entry.writeUInt8(0, 2); // palette
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(22, 12); // image offset = 6 + 16

  fs.writeFileSync(icoPath, Buffer.concat([header, entry, png]));
}

function isPeBinary(filePath) {
  if (!fs.existsSync(filePath)) return false;
  const buf = fs.readFileSync(filePath).subarray(0, 2);
  return buf[0] === 0x4d && buf[1] === 0x5a; // "MZ"
}

function verifyWindowsNodeModules(backendStageDir) {
  const betterSqliteNode = path.join(
    backendStageDir,
    'node_modules',
    'better-sqlite3',
    'build',
    'Release',
    'better_sqlite3.node'
  );
  if (fs.existsSync(betterSqliteNode)) {
    const pe = isPeBinary(betterSqliteNode);
    console.log(
      `better_sqlite3.node binary check: ${pe ? 'Windows PE (valid MZ)' : 'NOT Windows PE (fetch win32 prebuild before shipping)'}`
    );
    return pe;
  }
  return false;
}

function copyTree(src, dst, filterFn = () => true) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (!filterFn(ent.name)) continue;
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(s, d, filterFn);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

async function fetchFile(url, destPath) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed ${res.status} for ${url}`);
  const arr = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, arr);
}

function resolveClientDir(rawClient) {
  const clientsRoot = path.join(REPO_ROOT, 'clients');
  const directDir = path.join(clientsRoot, rawClient);
  if (fs.existsSync(path.join(directDir, 'config.json'))) {
    return { slug: rawClient, dir: directDir };
  }
  const normalized = rawClient
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const normDir = path.join(clientsRoot, normalized);
  if (normalized && fs.existsSync(path.join(normDir, 'config.json'))) {
    return { slug: normalized, dir: normDir };
  }
  if (fs.existsSync(clientsRoot)) {
    for (const ent of fs.readdirSync(clientsRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const cfgPath = path.join(clientsRoot, ent.name, 'config.json');
      if (!fs.existsSync(cfgPath)) continue;
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        const candidates = [ent.name, cfg.slug, cfg.appTitle, cfg.shop_name]
          .filter(Boolean)
          .map((s) => String(s).trim().toLowerCase());
        if (candidates.includes(rawClient.toLowerCase())) {
          return { slug: ent.name, dir: path.join(clientsRoot, ent.name) };
        }
      } catch {
        // ignore invalid config
      }
    }
  }
  throw new Error(`Client config not found: ${path.join(directDir, 'config.json')}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawClient = String(args.client || 'beauty-and-more').trim();
  const skipBuild = Boolean(args['skip-build']);
  const skipCompile = Boolean(args['skip-compile']);
  const fetchWinBinaries = Boolean(args['download-win-binaries']);
  const nodeWinVersion = String(args['node-version'] || '20.18.1');

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const version = pkg.version || '1.0.0';

  const { slug: clientName, dir: clientDir } = resolveClientDir(rawClient);
  const clientCfgPath = path.join(clientDir, 'config.json');
  const clientCfg = JSON.parse(fs.readFileSync(clientCfgPath, 'utf8'));
  const appTitle = clientCfg.appTitle || 'Beauty & More';

  if (!skipBuild) {
    execSync('npm --prefix frontend run build', { cwd: REPO_ROOT, stdio: 'inherit' });
  }

  const stageDir = path.join(REPO_ROOT, 'dist', 'stage', clientName);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // Copy core app files
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(stageDir, 'package.json'));
  copyTree(path.join(REPO_ROOT, 'frontend', 'dist'), path.join(stageDir, 'frontend', 'dist'));
  copyTree(path.join(REPO_ROOT, 'backend', 'src'), path.join(stageDir, 'backend', 'src'));
  copyTree(path.join(REPO_ROOT, 'backend', 'scripts'), path.join(stageDir, 'backend', 'scripts'));
  fs.copyFileSync(
    path.join(REPO_ROOT, 'backend', 'package.json'),
    path.join(stageDir, 'backend', 'package.json')
  );

  // Copy launcher & service config
  copyTree(path.join(REPO_ROOT, 'packaging', 'launcher'), path.join(stageDir, 'launcher'));
  fs.mkdirSync(path.join(stageDir, 'service'), { recursive: true });
  fs.copyFileSync(
    path.join(REPO_ROOT, 'packaging', 'KrishnaCollectionService.xml'),
    path.join(stageDir, 'service', 'KrishnaCollectionService.xml')
  );

  // Copy client white-label bundle + generate Windows .ico
  const stageClientDir = path.join(stageDir, 'client');
  copyTree(clientDir, stageClientDir);
  const clientLogoPng = path.join(stageClientDir, 'logo.png');
  const clientLogoIco = path.join(stageClientDir, 'logo.ico');
  if (fs.existsSync(clientLogoPng)) {
    pngToIco(clientLogoPng, clientLogoIco);
  }

  // Copy cached Windows runtime binaries if present in packaging/win-bin/ (or download on request)
  const runtimeDir = path.join(stageDir, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const winBinCache = path.join(REPO_ROOT, 'packaging', 'win-bin');
  const cachedNodeExe = path.join(winBinCache, 'node.exe');
  const cachedWinSw = path.join(winBinCache, 'winsw-x64.exe');

  if (fetchWinBinaries) {
    if (!fs.existsSync(cachedNodeExe)) {
      console.log(`Downloading portable Node.js v${nodeWinVersion} (win-x64)...`);
      await fetchFile(
        `https://nodejs.org/dist/v${nodeWinVersion}/win-x64/node.exe`,
        cachedNodeExe
      );
    }
    if (!fs.existsSync(cachedWinSw)) {
      console.log('Downloading WinSW v2.12.0 (x64)...');
      await fetchFile(
        'https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW-x64.exe',
        cachedWinSw
      );
    }
  }

  if (fs.existsSync(cachedNodeExe)) {
    fs.copyFileSync(cachedNodeExe, path.join(runtimeDir, 'node.exe'));
  }
  if (fs.existsSync(cachedWinSw)) {
    fs.copyFileSync(cachedWinSw, path.join(stageDir, 'service', 'winsw-x64.exe'));
  }

  // Copy production node_modules into stage backend & fetch win32 prebuilds if requested
  if (process.platform === 'win32' || args['include-node-modules']) {
    copyTree(path.join(REPO_ROOT, 'backend', 'node_modules'), path.join(stageDir, 'backend', 'node_modules'));
    if (fetchWinBinaries && process.platform !== 'win32') {
      execSync(
        `npx --yes prebuild-install --platform=win32 --arch=x64 --runtime=node --target=${nodeWinVersion}`,
        {
          cwd: path.join(stageDir, 'backend', 'node_modules', 'better-sqlite3'),
          stdio: 'inherit',
        }
      );
    }
    verifyWindowsNodeModules(path.join(stageDir, 'backend'));
  }

  const distDir = path.join(REPO_ROOT, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  const outExe = path.join(distDir, `${clientName.replace(/[^a-zA-Z0-9_-]/g, '')}-Setup-${version}.exe`);

function findMakensis() {
  const candidates =
    process.platform === 'win32'
      ? ['makensis', 'C:\\Program Files (x86)\\NSIS\\makensis.exe', 'C:\\Program Files\\NSIS\\makensis.exe']
      : ['makensis'];
  for (const bin of candidates) {
    try {
      const quoted = bin.includes(' ') ? `"${bin}"` : bin;
      execSync(`${quoted} -VERSION`, { stdio: 'ignore' });
      return quoted;
    } catch {
      // try next candidate
    }
  }
  return null;
}

  let nsisCompiled = false;
  if (!skipCompile) {
    const makensisBin = findMakensis();
    if (!makensisBin) {
      console.log('NSIS (makensis) not found locally — staged installer files ready at:', stageDir);
    } else {
      const nsiPath = path.join(REPO_ROOT, 'packaging', 'installer.nsi');
      const cmd = [
        makensisBin,
        `-DAPP_NAME="${appTitle}"`,
        `-DAPP_VERSION="${version}"`,
        `-DSTAGE_DIR="${stageDir}"`,
        `-DOUT_EXE="${outExe}"`,
        fs.existsSync(clientLogoIco) ? `-DICON_PATH="${clientLogoIco}"` : '',
        `"${nsiPath}"`,
      ]
        .filter(Boolean)
        .join(' ');
      execSync(cmd, { cwd: path.join(REPO_ROOT, 'packaging'), stdio: 'inherit' });
      nsisCompiled = true;

      // Optional Authenticode signing if KC_CODESIGN_CERT is set
      if (process.env.KC_CODESIGN_CERT && fs.existsSync(outExe)) {
        const cert = process.env.KC_CODESIGN_CERT;
        const pass = process.env.KC_CODESIGN_PASS || '';
        if (process.platform === 'win32') {
          execSync(
            `signtool sign /f "${cert}" ${pass ? `/p "${pass}"` : ''} /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 "${outExe}"`,
            { stdio: 'inherit' }
          );
        } else {
          execSync(
            `osslsigncode sign -pkcs12 "${cert}" ${pass ? `-pass "${pass}"` : ''} -n "${appTitle} POS" -t http://timestamp.digicert.com -in "${outExe}" -out "${outExe}.signed" && mv "${outExe}.signed" "${outExe}"`,
            { stdio: 'inherit' }
          );
        }
      }
    }
  }

  console.log(
    JSON.stringify(
      {
        client: clientName,
        version,
        stageDir,
        outExe: nsisCompiled ? outExe : null,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
