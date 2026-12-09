// Ed25519 public key used to verify offline .kcupdate packages (private key is NEVER shipped)
const EMBEDDED_PUBLIC_KEY = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAB764YWPS4V1Uo7c9hpo5swoJ4lMnuq0KCbLhZfICAj8=\n-----END PUBLIC KEY-----\n";

function getUpdatePublicKey() {
  if (process.env.KC_UPDATE_PUBLIC_KEY && process.env.KC_UPDATE_PUBLIC_KEY.trim()) {
    return process.env.KC_UPDATE_PUBLIC_KEY.trim().replace(/\\n/g, '\n');
  }
  return EMBEDDED_PUBLIC_KEY;
}

module.exports = { EMBEDDED_PUBLIC_KEY, getUpdatePublicKey };
