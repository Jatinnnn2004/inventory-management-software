const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const shouldWriteKeyFile = args.includes('--write-public-key') || !args.includes('--no-write');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const secretsDir = path.join(REPO_ROOT, '.secrets');
fs.mkdirSync(secretsDir, { recursive: true });
const privPath = path.join(secretsDir, 'kc-signing-private.pem');
fs.writeFileSync(privPath, privateKey, { mode: 0o600 });

const pubModulePath = path.join(REPO_ROOT, 'backend', 'src', 'utils', 'updatePublicKey.js');
if (shouldWriteKeyFile) {
  const content = `// Ed25519 public key used to verify offline .kcupdate packages (private key is NEVER shipped)
const EMBEDDED_PUBLIC_KEY = ${JSON.stringify(publicKey)};

function getUpdatePublicKey() {
  if (process.env.KC_UPDATE_PUBLIC_KEY && process.env.KC_UPDATE_PUBLIC_KEY.trim()) {
    return process.env.KC_UPDATE_PUBLIC_KEY.trim().replace(/\\\\n/g, '\\n');
  }
  return EMBEDDED_PUBLIC_KEY;
}

module.exports = { EMBEDDED_PUBLIC_KEY, getUpdatePublicKey };
`;
  fs.writeFileSync(pubModulePath, content, 'utf8');
}

console.log('Ed25519 signing keypair generated!');
console.log(`Private key saved locally (keep SECRET, do NOT commit): ${privPath}`);
console.log('To sign updates via env var, set:');
console.log(`KC_SIGNING_KEY="$(cat '${privPath}')"`);
if (shouldWriteKeyFile) {
  console.log(`Embedded public key written to: ${pubModulePath}`);
}
