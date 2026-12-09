# Deployment Checklist — Krishna Collection Windows POS

Use this checklist on site when setting up a client PC for the first time.

- [ ] **1. Install Software**
  Run `KrishnaCollection-Setup-<version>.exe` as Administrator. Verify port (`5050` default), keep **Desktop Shortcut** and **Start with Windows** checked (leave **Allow other devices on network** unchecked unless the shop uses a second billing tablet/PC on the same Wi-Fi).
- [ ] **2. First Login & Password Change**
  Double-click **Krishna Collection** on the Desktop. Log in with `admin` / `admin123` and set a strong new Admin password immediately (minimum 8 characters).
- [ ] **3. Generate Recovery Code & Save Admin Phone**
  Open **Settings -> Users & Recovery**, enter the Admin password to generate a one-time recovery code, click **Download .txt**, and save it off-PC (USB or WhatsApp Saved Messages). Add **Admin WhatsApp Mobile** under **Settings -> Staff, Lots & Commission Rules**.
- [ ] **4. Shop Details, Logo & Bill Footer**
  Open **Settings -> Shop & Bill Footer**. Confirm shop name, address lines, GSTIN, phone, Instagram, support phone, upload logo, and bill footer text.
- [ ] **5. Printer Setup & Calibration Tests**
  - **80mm Thermal Receipt Printer:** Set default paper size to **80mm Continuous**, scaling **100%**, margins **None**. Print a test Estimated/GST bill and confirm nothing clips.
  - **35x15 mm 2-Up Barcode Label Printer:** Select custom paper size **75 x 18 mm** (`Settings -> Barcode Labels` shows computed Roll Width), scaling **100%**, headers/footers **Off**. Run the printer's physical gap calibration, then click **Calibration Test Sheet** in the Label Modal and adjust left/top offset (`label_margin_left_mm`, `label_margin_top_mm`) until bars align cleanly.
- [ ] **6. Pair WhatsApp**
  Go to **WhatsApp**, click **Connect & Generate QR**, scan with the shop's WhatsApp Business/personal phone, verify **Connected** badge, and send a test message.
- [ ] **7. Create Staff Logins & Permissions**
  Under **Settings -> Users & Recovery**, create staff accounts (`staff` role). Under **Settings -> Staff, Lots & Commission Rules**, review staff inventory & return permissions.
- [ ] **8. Import Opening Products / Record Initial Purchases**
  Download templates via **Products & Stock -> Bulk Import** or enter items with **Add Product / Stock & Purchase Entry** (Cosmetics scan manufacturer barcode first; Jewellery & Undergarments auto-generate barcodes + bulk size/colour variants).
- [ ] **9. Verification Bills (1 GST + 1 Estimate)**
  Complete one **GST Bill** and one **Estimated Bill** in **POS Billing** with a barcode scanner; confirm 80mm receipt auto-prints, barcode scans accurately, and WhatsApp auto-sends PDF.
- [ ] **10. First Backup & Secondary Folder**
  In **Settings -> Backup & Export**, configure the optional **Secondary Backup Folder** (USB drive or synced OneDrive/Google Drive folder) and click **Backup Now**.
- [ ] **11. Reboot Test**
  Restart Windows, log back in, double-click the **Krishna Collection** Desktop shortcut, and confirm the Windows service starts automatically and opens POS without opening any console window.
- [ ] **12. Client Handover**
  Hand over [CLIENT_GUIDE.md](CLIENT_GUIDE.md), show **Lock Admin**, and leave the Admin Recovery `.txt` safely stored with the shop owner.
