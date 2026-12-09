const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const AdmZip = require('adm-zip');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');
const { seedDatabase } = require('../src/db/seed');
const { createBackupSnapshot } = require('../src/utils/backup');
const { resolveGstRate, calculateGstBreakdown } = require('../src/utils/gst');

test('Phase G (Packaged Backups, Secondary Sync, Invalid Templates, White-Label Seed & GST Matrix)', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'admin123' },
    })
  ).data.token;

  await t.test('Backup snapshot captures online DB + uploads, copies to secondary folder, prunes retention, and restores ZIP', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-bkp-test-'));
    t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

    const backupsDir = path.join(tmpRoot, 'backups');
    const secondaryDir = path.join(tmpRoot, 'usb-backup');
    const uploadsDir = path.join(tmpRoot, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, 'sample-logo.txt'), 'logo-bytes');

    const db = getDb();
    // Create 4 snapshots with keepCount = 2 -> only 2 remain
    let latestSnap;
    for (let i = 0; i < 4; i += 1) {
      latestSnap = await createBackupSnapshot(db, {
        reason: `test${i}`,
        keepCount: 2,
        backupsDir,
        uploadsDir,
        secondaryDir,
      });
      await new Promise((r) => setTimeout(r, 15));
    }

    const kept = fs.readdirSync(backupsDir).filter((f) => f.endsWith('.zip'));
    const keptSec = fs.readdirSync(secondaryDir).filter((f) => f.endsWith('.zip'));
    assert.equal(kept.length, 2);
    assert.equal(keptSec.length, 2);

    const zip = new AdmZip(latestSnap.filePath);
    assert.ok(zip.getEntry('krishna_collection.db'), 'Backup ZIP must include krishna_collection.db');
    assert.ok(zip.getEntry('uploads/sample-logo.txt'), 'Backup ZIP must include uploads/');

    // Restore from ZIP via API
    const fd = new FormData();
    fd.append('backup', new Blob([fs.readFileSync(latestSnap.filePath)]), latestSnap.fileName);
    const restoreRes = await fetch(`${srv.baseUrl}/api/import-export/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: fd,
    });
    assert.equal(restoreRes.status, 200);
  });

  await t.test('Rejects invalid label dimensions and invalid shop/bill templates', async () => {
    const badWidth = await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { label_width_mm: '0' } },
    });
    assert.equal(badWidth.status, 400);

    const badCols = await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { label_columns: '99' } },
    });
    assert.equal(badCols.status, 400);

    const emptyShop = await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { shop_name: '   ' } },
    });
    assert.equal(emptyShop.status, 400);

    const badLabelCall = await srv.request('POST', '/api/labels/pdf', {
      token: adminToken,
      body: { items: [{ barcode: '100001', name: 'Test', selling_price: 100 }], settings_override: { label_height_mm: -5 } },
    });
    assert.equal(badLabelCall.status, 400);
  });

  await t.test('White-label first-run seed populates client details without overwriting admin edits', () => {
    const memDb = new Database(':memory:');
    t.after(() => memDb.close());

    seedDatabase(memDb, {
      clientConfig: {
        shop_name: 'ROYAL BOUTIQUE',
        shop_address_line1: '10 MG Road',
        support_phone: '9800012345',
      },
    });
    assert.equal(
      memDb.prepare(`SELECT value FROM settings WHERE key = 'shop_name'`).get().value,
      'ROYAL BOUTIQUE'
    );

    // Admin customizes shop_name; re-running seedDatabase must preserve admin's edit
    memDb.prepare(`UPDATE settings SET value = 'ROYAL BOUTIQUE PLUS' WHERE key = 'shop_name'`).run();
    seedDatabase(memDb, {
      clientConfig: { shop_name: 'ROYAL BOUTIQUE' },
    });
    assert.equal(
      memDb.prepare(`SELECT value FROM settings WHERE key = 'shop_name'`).get().value,
      'ROYAL BOUTIQUE PLUS'
    );
  });

  await t.test('GST rate priority matrix (override -> slab -> type default) & CGST/SGST vs IGST', () => {
    const typeRule = { default_gst_pct: 12, slab_enabled: 1, slab_threshold: 2500, slab_below_gst: 5, slab_above_gst: 18 };
    // Product override wins over slab & type default
    assert.equal(
      resolveGstRate({ gstEnabled: true, billType: 'gst', productGstOverride: 28, productType: typeRule, unitDiscountedPrice: 1000 }),
      28
    );
    // Slab applies when no override
    assert.equal(
      resolveGstRate({ gstEnabled: true, billType: 'gst', productGstOverride: null, productType: typeRule, unitDiscountedPrice: 3000 }),
      18
    );
    assert.equal(
      resolveGstRate({ gstEnabled: true, billType: 'gst', productGstOverride: null, productType: typeRule, unitDiscountedPrice: 2000 }),
      5
    );
    // Local vs Interstate breakdown
    const localGst = calculateGstBreakdown({ inclusiveAmount: 1180, gstRate: 18, billingState: 'local', billType: 'gst', gstEnabled: true });
    assert.equal(localGst.taxableValue, 1000);
    assert.equal(localGst.cgst, 90);
    assert.equal(localGst.sgst, 90);
    assert.equal(localGst.igst, 0);

    const igst = calculateGstBreakdown({ inclusiveAmount: 1180, gstRate: 18, billingState: 'interstate', billType: 'gst', gstEnabled: true });
    assert.equal(igst.cgst, 0);
    assert.equal(igst.sgst, 0);
    assert.equal(igst.igst, 180);
  });
});
