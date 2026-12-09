# Krishna Collection — Inventory Management, POS & Billing

Full-stack Inventory Management, Thermal POS Billing, Barcode Label Printing, WhatsApp Invoice Delivery, Returns/Exchanges, Target-Based Commissions, and Windows Packaging for **Krishna Collection**.

## Quick Commands

### Run Locally (Mac / Linux / Dev)
```bash
npm run install:all
npm run build:frontend
npm run seed
npm start
# Open http://localhost:5050 (default login: admin / admin123 — forced change on first login)
```

### Run Tests
```bash
npm test                                  # Backend unit & integration tests (node --test)
npm --prefix frontend run build           # Verify production React/Vite bundle
```

### Admin Password CLI Reset
```bash
npm run reset-admin -- --user admin --password <NewStrongPassword>
```

### Generate Update Signing Keypair (Developer Machine Only)
```bash
npm run gen-signing-key
# Stores private key in .secrets/kc-signing-private.pem (gitignored)
# Embeds public key in backend/src/utils/updatePublicKey.js
```

### Build Signed Offline Update (`.kcupdate`)
```bash
KC_SIGNING_KEY="$(cat .secrets/kc-signing-private.pem)" npm run build:update -- --changelog "Bug fixes and improvements"
# Produces dist/krishna-update-<version>.kcupdate
```

### Build Windows Installer (`.exe`)
```bash
# Optional code signing environment variables (omitting builds an unsigned installer triggering SmartScreen):
# export KC_CODESIGN_CERT="/path/to/cert.pfx"
# export KC_CODESIGN_PASS="your-cert-password"

npm run build:installer -- --client krishna-collection --download-win-binaries --include-node-modules
# Produces dist/krishna-collection-Setup-<version>.exe (requires NSIS `makensis`)
# Or trigger GitHub Actions workflow `.github/workflows/windows-installer.yml` on windows-latest.
```

## Code Signing Note (Windows SmartScreen)
Unsigned Windows `.exe` installers trigger Microsoft Defender SmartScreen warnings ("Windows protected your PC"). To sign releases:
1. Obtain a Code Signing certificate (`.pfx` / PKCS#12 or EV token).
2. Set `KC_CODESIGN_CERT` (file path) and `KC_CODESIGN_PASS` (password) before running `npm run build:installer` (or add them as GitHub repository secrets for `windows-installer.yml`).
3. Both Windows `signtool` and macOS/Linux `osslsigncode` are automatically invoked when `KC_CODESIGN_CERT` is set.

## Printer & Hardware Setup
- **80mm Thermal Receipt Printer:** 80mm paper roll, scale 100%, margins None. Shop details & footer come dynamically from **Settings**.
- **35x15 mm 2-Up Label Printer:** 2 labels across, default 35x15 mm, 3 mm gaps (`75 x 18 mm` roll size), scale 100%, no headers/footers. Use **Calibration Test Sheet** inside the Print Labels dialog to tune X/Y offsets after loading a new ribbon roll.

## WhatsApp Transport Note
- Uses `whatsapp-web.js` (`LocalAuth` saved in `whatsapp-session/` / `wwebjs_auth/`) via an asynchronous background queue so POS checkout never slows down or fails if WhatsApp is offline.
- Transport calls are abstracted in `backend/src/services/whatsappService.js` for straightforward replacement with the official WhatsApp Cloud API later.

## Documentation
- [Deployment Checklist](DEPLOYMENT_CHECKLIST.md)
- [Client Daily Guide](CLIENT_GUIDE.md)
