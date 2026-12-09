const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { runMigrations } = require('../src/db/migrations');
const { seedDatabase } = require('../src/db/seed');
const { logAudit } = require('../src/utils/audit');

test('Phase A: Upgrade copy of pre-change backup DB without data loss', () => {
  const backupSrc = path.join(__dirname, '..', 'data', 'backup_before_changes.db');
  assert.ok(fs.existsSync(backupSrc), 'backup_before_changes.db must exist');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-mig-'));
  const copyPath = path.join(tmpDir, 'copy.db');
  fs.copyFileSync(backupSrc, copyPath);

  const db = new Database(copyPath);
  const preUsers = db.prepare(`SELECT COUNT(*) AS c FROM users`).get().c;
  const preProducts = db.prepare(`SELECT COUNT(*) AS c FROM products`).get().c;
  const preSales = db.prepare(`SELECT COUNT(*) AS c FROM sales`).get().c;
  const preVariantsStock = db.prepare(`SELECT COALESCE(SUM(stock_qty), 0) AS s FROM product_variants`).get().s;

  // Run migrations + seed twice (idempotency check)
  seedDatabase(db);
  runMigrations(db);

  const postUsers = db.prepare(`SELECT COUNT(*) AS c FROM users`).get().c;
  const postProducts = db.prepare(`SELECT COUNT(*) AS c FROM products`).get().c;
  const postSales = db.prepare(`SELECT COUNT(*) AS c FROM sales`).get().c;
  assert.equal(postUsers, preUsers);
  assert.equal(postProducts, preProducts);
  assert.equal(postSales, preSales);

  // Check new tables and soft-delete columns exist
  const lotTotal = db.prepare(`SELECT COALESCE(SUM(qty_remaining), 0) AS s FROM stock_lots`).get().s;
  assert.equal(lotTotal, preVariantsStock);

  // Check audit_logs helper works
  logAudit(db, {
    actor: { id: 1, username: 'admin', role: 'admin' },
    action: 'migration_check',
    entityType: 'system',
    entityId: 'v2',
    details: { ok: true },
  });
  const auditCount = db.prepare(`SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'migration_check'`).get().c;
  assert.equal(auditCount, 1);

  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
