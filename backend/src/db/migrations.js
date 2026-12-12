const path = require('path');
const fs = require('fs');
const { getDb } = require('./connection');
const { getBackupsDir, getPackageVersion } = require('../utils/appPaths');

function getTableColumns(db, tableName) {
  return db.prepare(`PRAGMA table_info(${tableName})`).all();
}

function hasColumn(db, tableName, colName) {
  return getTableColumns(db, tableName).some((c) => c.name === colName);
}

function addColumnIfMissing(db, tableName, colName, definition) {
  if (!hasColumn(db, tableName, colName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${colName} ${definition};`);
  }
}

function rebuildSalesReturnsIfNeeded(db) {
  const cols = getTableColumns(db, 'sales_returns');
  const saleIdCol = cols.find((c) => c.name === 'sale_id');
  if (!saleIdCol || saleIdCol.notnull === 0) return;

  db.pragma('foreign_keys = OFF');
  db.exec(`
    BEGIN TRANSACTION;
    CREATE TABLE sales_returns_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_no TEXT NOT NULL UNIQUE,
      sale_id INTEGER REFERENCES sales(id),
      sale_item_id INTEGER REFERENCES sale_items(id),
      product_id INTEGER REFERENCES products(id),
      variant_id INTEGER REFERENCES product_variants(id),
      qty INTEGER NOT NULL,
      return_type TEXT NOT NULL CHECK(return_type IN ('usage', 'wastage')),
      refund_method TEXT NOT NULL CHECK(refund_method IN ('refund', 'exchange')),
      refund_amount REAL NOT NULL DEFAULT 0,
      customer_phone TEXT DEFAULT '',
      customer_name TEXT DEFAULT '',
      reason TEXT DEFAULT '',
      piece_ids_json TEXT DEFAULT '[]',
      replacement_sale_id INTEGER REFERENCES sales(id),
      commission_clawback REAL NOT NULL DEFAULT 0,
      gst_reversed REAL NOT NULL DEFAULT 0,
      cgst_reversed REAL NOT NULL DEFAULT 0,
      sgst_reversed REAL NOT NULL DEFAULT 0,
      igst_reversed REAL NOT NULL DEFAULT 0,
      taxable_reversed REAL NOT NULL DEFAULT 0,
      admin_override INTEGER NOT NULL DEFAULT 0,
      is_manual INTEGER NOT NULL DEFAULT 0,
      discount_carried_pct REAL NOT NULL DEFAULT 0,
      original_mrp REAL NOT NULL DEFAULT 0,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );
    INSERT INTO sales_returns_new (
      id, return_no, sale_id, sale_item_id, product_id, variant_id, qty,
      return_type, refund_method, refund_amount, customer_phone, customer_name,
      reason, piece_ids_json, replacement_sale_id, commission_clawback,
      gst_reversed, cgst_reversed, sgst_reversed, igst_reversed, taxable_reversed,
      admin_override, created_by, created_at
    )
    SELECT
      id, return_no, sale_id, sale_item_id, product_id, variant_id, qty,
      return_type, refund_method, refund_amount, customer_phone, customer_name,
      reason, piece_ids_json, replacement_sale_id, commission_clawback,
      gst_reversed, cgst_reversed, sgst_reversed, igst_reversed, taxable_reversed,
      admin_override, created_by, created_at
    FROM sales_returns;
    DROP TABLE sales_returns;
    ALTER TABLE sales_returns_new RENAME TO sales_returns;
    COMMIT;
  `);
  db.pragma('foreign_keys = ON');
}

function rebuildReturnItemsIfNeeded(db) {
  const cols = getTableColumns(db, 'return_items');
  const saleItemCol = cols.find((c) => c.name === 'sale_item_id');
  if (!saleItemCol || saleItemCol.notnull === 0) return;

  db.pragma('foreign_keys = OFF');
  db.exec(`
    BEGIN TRANSACTION;
    CREATE TABLE return_items_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_id INTEGER NOT NULL REFERENCES sales_returns(id) ON DELETE CASCADE,
      sale_item_id INTEGER REFERENCES sale_items(id),
      product_id INTEGER REFERENCES products(id),
      variant_id INTEGER REFERENCES product_variants(id),
      qty INTEGER NOT NULL,
      unit_refund REAL NOT NULL DEFAULT 0,
      line_refund REAL NOT NULL DEFAULT 0,
      return_type TEXT NOT NULL,
      piece_ids_json TEXT DEFAULT '[]'
    );
    INSERT INTO return_items_new (id, return_id, sale_item_id, product_id, variant_id, qty, unit_refund, line_refund, return_type, piece_ids_json)
    SELECT id, return_id, sale_item_id, product_id, variant_id, qty, unit_refund, line_refund, return_type, piece_ids_json FROM return_items;
    DROP TABLE return_items;
    ALTER TABLE return_items_new RENAME TO return_items;
    COMMIT;
  `);
  db.pragma('foreign_keys = ON');
}

function upgradeCheckConstraintsIfNeeded(db) {
  const smRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'stock_movements'`)
    .get();
  if (smRow?.sql && !smRow.sql.includes('sale_delete_restore')) {
    db.pragma('foreign_keys = OFF');
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE stock_movements_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id INTEGER NOT NULL REFERENCES products(id),
        variant_id INTEGER NOT NULL REFERENCES product_variants(id),
        movement_type TEXT NOT NULL CHECK(movement_type IN ('opening', 'purchase', 'sale', 'return_usage', 'return_wastage', 'adjustment', 'return_delete_reversal', 'import', 'sale_delete_restore', 'purchase_delete')),
        qty_change INTEGER NOT NULL,
        stock_before INTEGER NOT NULL,
        stock_after INTEGER NOT NULL,
        reason TEXT DEFAULT '',
        reference_type TEXT DEFAULT '',
        reference_id INTEGER,
        created_by INTEGER REFERENCES users(id),
        created_at TEXT DEFAULT (datetime('now', 'localtime'))
      );
      INSERT INTO stock_movements_new SELECT * FROM stock_movements;
      DROP TABLE stock_movements;
      ALTER TABLE stock_movements_new RENAME TO stock_movements;
      COMMIT;
    `);
    db.pragma('foreign_keys = ON');
  }

  const scRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'store_credit_ledger'`)
    .get();
  if (scRow?.sql && !scRow.sql.includes('sale_deleted')) {
    db.pragma('foreign_keys = OFF');
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE store_credit_ledger_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        phone TEXT NOT NULL,
        change_amount REAL NOT NULL,
        balance_after REAL NOT NULL,
        entry_type TEXT NOT NULL CHECK(entry_type IN ('return_credit', 'sale_used', 'return_deleted', 'manual_adjustment', 'sale_deleted')),
        reference_type TEXT DEFAULT '',
        reference_id INTEGER,
        note TEXT DEFAULT '',
        created_by INTEGER REFERENCES users(id),
        created_at TEXT DEFAULT (datetime('now', 'localtime'))
      );
      INSERT INTO store_credit_ledger_new SELECT * FROM store_credit_ledger;
      DROP TABLE store_credit_ledger;
      ALTER TABLE store_credit_ledger_new RENAME TO store_credit_ledger;
      COMMIT;
    `);
    db.pragma('foreign_keys = ON');
  }
}

function runPreMigrationVacuumBackup(db) {
  try {
    const hasUsers = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
      .get();
    if (!hasUsers) return;
    const dbFile = db.name;
    if (!dbFile || dbFile === ':memory:') return;

    const currentVer = getPackageVersion();
    const hasSettings = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'settings'`)
      .get();
    let prevSchemaVer = '';
    if (hasSettings) {
      const row = db.prepare(`SELECT value FROM settings WHERE key = 'schema_version'`).get();
      prevSchemaVer = row?.value || '';
    }
    if (prevSchemaVer === currentVer) return;

    const backupsDir = getBackupsDir();
    fs.mkdirSync(backupsDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const dest = path.join(backupsDir, `kc-backup-${stamp}-premigration.db`);
    if (fs.existsSync(dest)) fs.unlinkSync(dest);
    const escaped = dest.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}';`);
  } catch {
    // Non-fatal in test/restricted environments
  }
}

function runMigrations(db = getDb()) {
  runPreMigrationVacuumBackup(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT DEFAULT '',
      role_title TEXT DEFAULT 'Salesperson',
      commission_type TEXT NOT NULL DEFAULT 'percent_all' CHECK(commission_type IN ('none', 'percent_all', 'per_type')),
      commission_pct REAL NOT NULL DEFAULT 0,
      commission_rules_json TEXT DEFAULT '{}',
      target_amount_override REAL,
      target_reward_override REAL,
      is_active INTEGER NOT NULL DEFAULT 1,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'staff')),
      must_change_password INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      token_version INTEGER NOT NULL DEFAULT 1,
      employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS product_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      slug TEXT NOT NULL UNIQUE,
      has_manufacturer_barcode INTEGER NOT NULL DEFAULT 0,
      has_variants INTEGER NOT NULL DEFAULT 0,
      barcode_prefix TEXT NOT NULL DEFAULT 'KP',
      default_gst_pct REAL NOT NULL DEFAULT 5,
      slab_enabled INTEGER NOT NULL DEFAULT 0,
      slab_threshold REAL NOT NULL DEFAULT 2500,
      slab_below_gst REAL NOT NULL DEFAULT 5,
      slab_above_gst REAL NOT NULL DEFAULT 18,
      return_policy TEXT NOT NULL DEFAULT 'allowed' CHECK(return_policy IN ('allowed', 'exchange_only', 'no_return')),
      return_window_days INTEGER NOT NULL DEFAULT 3,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_type_id INTEGER NOT NULL REFERENCES product_types(id),
      name TEXT NOT NULL,
      brand TEXT DEFAULT '',
      category TEXT DEFAULT '',
      fabric TEXT DEFAULT '',
      item_code TEXT DEFAULT '',
      hsn_code TEXT DEFAULT '',
      description TEXT DEFAULT '',
      image_path TEXT DEFAULT '',
      cost_price REAL NOT NULL DEFAULT 0,
      mrp REAL NOT NULL DEFAULT 0,
      selling_price REAL NOT NULL DEFAULT 0,
      gst_rate_override REAL,
      low_stock_alert INTEGER NOT NULL DEFAULT 5,
      is_active INTEGER NOT NULL DEFAULT 1,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS product_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      size TEXT NOT NULL DEFAULT '',
      colour TEXT NOT NULL DEFAULT '',
      variant_label TEXT NOT NULL DEFAULT '',
      sku TEXT DEFAULT '',
      barcode TEXT NOT NULL UNIQUE,
      cost_price REAL NOT NULL DEFAULT 0,
      mrp REAL NOT NULL DEFAULT 0,
      selling_price REAL NOT NULL DEFAULT 0,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      low_stock_alert INTEGER NOT NULL DEFAULT 5,
      batch_no TEXT DEFAULT '',
      expiry_date TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS product_pieces (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      variant_id INTEGER NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
      piece_barcode TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'in_stock' CHECK(status IN ('in_stock', 'sold', 'returned_usage', 'wastage')),
      sale_id INTEGER,
      return_id INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      variant_id INTEGER NOT NULL REFERENCES product_variants(id),
      movement_type TEXT NOT NULL CHECK(movement_type IN ('opening', 'purchase', 'sale', 'return_usage', 'return_wastage', 'adjustment', 'return_delete_reversal', 'import', 'sale_delete_restore', 'purchase_delete')),
      qty_change INTEGER NOT NULL,
      stock_before INTEGER NOT NULL,
      stock_after INTEGER NOT NULL,
      reason TEXT DEFAULT '',
      reference_type TEXT DEFAULT '',
      reference_id INTEGER,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL UNIQUE,
      gstin TEXT DEFAULT '',
      state TEXT DEFAULT '',
      loyalty_points INTEGER NOT NULL DEFAULT 0,
      credit_balance REAL NOT NULL DEFAULT 0,
      total_spent REAL NOT NULL DEFAULT 0,
      visit_count INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS customer_credits (
      phone TEXT PRIMARY KEY,
      customer_name TEXT DEFAULT '',
      balance REAL NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      phone TEXT DEFAULT '',
      gstin TEXT DEFAULT '',
      address TEXT DEFAULT '',
      deleted_at TEXT,
      deleted_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_no TEXT NOT NULL UNIQUE,
      supplier_id INTEGER REFERENCES suppliers(id),
      supplier_name TEXT NOT NULL,
      supplier_phone TEXT DEFAULT '',
      supplier_invoice_no TEXT DEFAULT '',
      purchase_date TEXT NOT NULL,
      bill_type TEXT NOT NULL DEFAULT 'gst' CHECK(bill_type IN ('gst', 'estimate')),
      payment_status TEXT NOT NULL DEFAULT 'paid' CHECK(payment_status IN ('paid', 'partial', 'unpaid')),
      amount_paid REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'cash',
      total_amount REAL NOT NULL DEFAULT 0,
      notes TEXT DEFAULT '',
      deleted_at TEXT,
      deleted_by INTEGER,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS purchase_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      variant_id INTEGER NOT NULL REFERENCES product_variants(id),
      qty INTEGER NOT NULL,
      cost_price REAL NOT NULL DEFAULT 0,
      cost_includes_gst INTEGER NOT NULL DEFAULT 0,
      gst_rate REAL NOT NULL DEFAULT 0,
      unit_cost_excl_gst REAL NOT NULL DEFAULT 0,
      mrp REAL NOT NULL DEFAULT 0,
      selling_price REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS stock_lots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      variant_id INTEGER NOT NULL REFERENCES product_variants(id),
      purchase_id INTEGER REFERENCES purchases(id),
      purchase_item_id INTEGER REFERENCES purchase_items(id),
      bill_type TEXT NOT NULL DEFAULT 'gst' CHECK(bill_type IN ('gst', 'estimate')),
      qty_in INTEGER NOT NULL,
      qty_remaining INTEGER NOT NULL,
      unit_cost REAL NOT NULL DEFAULT 0,
      purchase_date TEXT NOT NULL,
      is_opening INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_no TEXT NOT NULL UNIQUE,
      bill_type TEXT NOT NULL DEFAULT 'gst' CHECK(bill_type IN ('gst', 'estimate')),
      customer_id INTEGER REFERENCES customers(id),
      customer_name TEXT DEFAULT '',
      customer_phone TEXT DEFAULT '',
      customer_gstin TEXT DEFAULT '',
      billing_state TEXT DEFAULT 'local' CHECK(billing_state IN ('local', 'interstate')),
      salesperson_id INTEGER REFERENCES employees(id),
      salesperson_name TEXT DEFAULT 'Admin (No Commission)',
      total_items INTEGER NOT NULL DEFAULT 0,
      total_mrp REAL NOT NULL DEFAULT 0,
      item_discount_total REAL NOT NULL DEFAULT 0,
      bill_discount_type TEXT DEFAULT 'none' CHECK(bill_discount_type IN ('none', 'percent', 'fixed')),
      bill_discount_value REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      taxable_amount REAL NOT NULL DEFAULT 0,
      cgst_amount REAL NOT NULL DEFAULT 0,
      sgst_amount REAL NOT NULL DEFAULT 0,
      igst_amount REAL NOT NULL DEFAULT 0,
      total_gst REAL NOT NULL DEFAULT 0,
      round_off REAL NOT NULL DEFAULT 0,
      grand_total REAL NOT NULL DEFAULT 0,
      exchange_credit_used REAL NOT NULL DEFAULT 0,
      loyalty_points_redeemed INTEGER NOT NULL DEFAULT 0,
      loyalty_discount REAL NOT NULL DEFAULT 0,
      loyalty_points_earned INTEGER NOT NULL DEFAULT 0,
      net_paid REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'cash' CHECK(payment_mode IN ('cash', 'upi', 'card', 'split')),
      split_cash REAL NOT NULL DEFAULT 0,
      split_upi REAL NOT NULL DEFAULT 0,
      split_card REAL NOT NULL DEFAULT 0,
      total_cost REAL NOT NULL DEFAULT 0,
      parent_checkout_id TEXT DEFAULT '',
      whatsapp_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK(whatsapp_status IN ('pending', 'sent', 'failed', 'not_applicable')),
      whatsapp_error TEXT DEFAULT '',
      whatsapp_sent_at TEXT,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      variant_id INTEGER NOT NULL REFERENCES product_variants(id),
      product_type_id INTEGER NOT NULL REFERENCES product_types(id),
      product_name TEXT NOT NULL,
      variant_label TEXT DEFAULT '',
      size TEXT DEFAULT '',
      colour TEXT DEFAULT '',
      barcode TEXT NOT NULL,
      piece_ids_json TEXT DEFAULT '[]',
      qty INTEGER NOT NULL,
      cost_price REAL NOT NULL DEFAULT 0,
      mrp REAL NOT NULL DEFAULT 0,
      unit_price REAL NOT NULL DEFAULT 0,
      discount_type TEXT DEFAULT 'none' CHECK(discount_type IN ('none', 'percent', 'fixed')),
      discount_value REAL NOT NULL DEFAULT 0,
      item_discount_amount REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      bill_discount_share REAL NOT NULL DEFAULT 0,
      net_line_amount REAL NOT NULL DEFAULT 0,
      effective_discount_pct REAL NOT NULL DEFAULT 0,
      lot_bill_type TEXT DEFAULT '',
      gst_rate REAL NOT NULL DEFAULT 0,
      taxable_value REAL NOT NULL DEFAULT 0,
      cgst_amount REAL NOT NULL DEFAULT 0,
      sgst_amount REAL NOT NULL DEFAULT 0,
      igst_amount REAL NOT NULL DEFAULT 0,
      gst_amount REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sale_item_lots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      sale_item_id INTEGER NOT NULL REFERENCES sale_items(id) ON DELETE CASCADE,
      lot_id INTEGER NOT NULL REFERENCES stock_lots(id),
      qty_allocated INTEGER NOT NULL,
      qty_returned INTEGER NOT NULL DEFAULT 0,
      unit_cost REAL NOT NULL DEFAULT 0,
      bill_type TEXT NOT NULL DEFAULT 'gst'
    );

    CREATE TABLE IF NOT EXISTS sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_no TEXT NOT NULL UNIQUE,
      sale_id INTEGER REFERENCES sales(id),
      sale_item_id INTEGER REFERENCES sale_items(id),
      product_id INTEGER REFERENCES products(id),
      variant_id INTEGER REFERENCES product_variants(id),
      qty INTEGER NOT NULL,
      return_type TEXT NOT NULL CHECK(return_type IN ('usage', 'wastage')),
      refund_method TEXT NOT NULL CHECK(refund_method IN ('refund', 'exchange')),
      refund_amount REAL NOT NULL DEFAULT 0,
      customer_phone TEXT DEFAULT '',
      customer_name TEXT DEFAULT '',
      reason TEXT DEFAULT '',
      piece_ids_json TEXT DEFAULT '[]',
      replacement_sale_id INTEGER REFERENCES sales(id),
      commission_clawback REAL NOT NULL DEFAULT 0,
      gst_reversed REAL NOT NULL DEFAULT 0,
      cgst_reversed REAL NOT NULL DEFAULT 0,
      sgst_reversed REAL NOT NULL DEFAULT 0,
      igst_reversed REAL NOT NULL DEFAULT 0,
      taxable_reversed REAL NOT NULL DEFAULT 0,
      admin_override INTEGER NOT NULL DEFAULT 0,
      is_manual INTEGER NOT NULL DEFAULT 0,
      discount_carried_pct REAL NOT NULL DEFAULT 0,
      original_mrp REAL NOT NULL DEFAULT 0,
      deleted_at TEXT,
      deleted_by INTEGER,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS return_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_id INTEGER NOT NULL REFERENCES sales_returns(id) ON DELETE CASCADE,
      sale_item_id INTEGER REFERENCES sale_items(id),
      product_id INTEGER REFERENCES products(id),
      variant_id INTEGER REFERENCES product_variants(id),
      qty INTEGER NOT NULL,
      unit_refund REAL NOT NULL DEFAULT 0,
      line_refund REAL NOT NULL DEFAULT 0,
      return_type TEXT NOT NULL,
      piece_ids_json TEXT DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS store_credit_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone TEXT NOT NULL,
      change_amount REAL NOT NULL,
      balance_after REAL NOT NULL,
      entry_type TEXT NOT NULL CHECK(entry_type IN ('return_credit', 'sale_used', 'return_deleted', 'manual_adjustment', 'sale_deleted')),
      reference_type TEXT DEFAULT '',
      reference_id INTEGER,
      note TEXT DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS loyalty_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      phone TEXT NOT NULL,
      points_change INTEGER NOT NULL,
      points_after INTEGER NOT NULL,
      entry_type TEXT NOT NULL CHECK(entry_type IN ('earned', 'redeemed', 'adjusted', 'reversed')),
      sale_id INTEGER REFERENCES sales(id),
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS commissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id),
      sale_id INTEGER REFERENCES sales(id),
      return_id INTEGER REFERENCES sales_returns(id),
      base_amount REAL NOT NULL DEFAULT 0,
      commission_pct REAL NOT NULL DEFAULT 0,
      commission_amount REAL NOT NULL DEFAULT 0,
      entry_type TEXT NOT NULL CHECK(entry_type IN ('sale', 'clawback', 'clawback_reversal')),
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS employee_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id),
      sale_id INTEGER REFERENCES sales(id),
      return_id INTEGER REFERENCES sales_returns(id),
      type TEXT NOT NULL DEFAULT 'commission',
      amount REAL NOT NULL,
      description TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS commission_periods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id),
      period_key TEXT NOT NULL,
      period_type TEXT NOT NULL DEFAULT 'monthly',
      net_sales REAL NOT NULL DEFAULT 0,
      targets_reached INTEGER NOT NULL DEFAULT 0,
      commission_earned REAL NOT NULL DEFAULT 0,
      adjustments REAL NOT NULL DEFAULT 0,
      net_payable REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'unpaid' CHECK(status IN ('unpaid', 'paid')),
      paid_at TEXT,
      paid_amount REAL NOT NULL DEFAULT 0,
      paid_by INTEGER,
      UNIQUE(employee_id, period_key, period_type)
    );

    CREATE TABLE IF NOT EXISTS commission_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id),
      return_id INTEGER REFERENCES sales_returns(id),
      original_period_key TEXT NOT NULL,
      applied_period_key TEXT NOT NULL,
      amount REAL NOT NULL,
      note TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS employee_attendance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL REFERENCES employees(id),
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'present' CHECK(status IN ('present', 'absent', 'half_day', 'leave')),
      note TEXT DEFAULT '',
      deleted_at TEXT,
      deleted_by INTEGER,
      UNIQUE(employee_id, attendance_date)
    );

    CREATE TABLE IF NOT EXISTS whatsapp_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
      return_id INTEGER REFERENCES sales_returns(id) ON DELETE SET NULL,
      phone TEXT NOT NULL,
      message_text TEXT DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('pending', 'sent', 'failed')),
      error_message TEXT DEFAULT '',
      sent_at TEXT,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS barcode_sequences (
      prefix TEXT PRIMARY KEY,
      last_number INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS password_reset_otps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      otp_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      used_at TEXT,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS admin_recovery_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      actor_username TEXT DEFAULT '',
      actor_role TEXT DEFAULT '',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      details_json TEXT DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_date TEXT NOT NULL DEFAULT (date('now', 'localtime')),
      category TEXT NOT NULL DEFAULT 'General',
      title TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      payment_mode TEXT NOT NULL DEFAULT 'cash',
      paid_to TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      deleted_at TEXT,
      deleted_by INTEGER,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );
  `);

  addColumnIfMissing(db, 'employees', 'target_amount_override', 'REAL');
  addColumnIfMissing(db, 'employees', 'target_reward_override', 'REAL');
  addColumnIfMissing(db, 'employees', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'employees', 'deleted_by', 'INTEGER');

  addColumnIfMissing(db, 'users', 'token_version', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing(db, 'users', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'users', 'deleted_by', 'INTEGER');

  addColumnIfMissing(db, 'product_types', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'product_types', 'deleted_by', 'INTEGER');

  addColumnIfMissing(db, 'products', 'hsn_code', "TEXT DEFAULT ''");
  addColumnIfMissing(db, 'products', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'products', 'deleted_by', 'INTEGER');

  addColumnIfMissing(db, 'product_variants', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'product_variants', 'deleted_by', 'INTEGER');

  addColumnIfMissing(db, 'customers', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'customers', 'deleted_by', 'INTEGER');

  addColumnIfMissing(db, 'purchases', 'supplier_id', 'INTEGER');
  addColumnIfMissing(db, 'purchases', 'bill_type', "TEXT NOT NULL DEFAULT 'gst'");
  addColumnIfMissing(db, 'purchases', 'payment_status', "TEXT NOT NULL DEFAULT 'paid'");
  addColumnIfMissing(db, 'purchases', 'amount_paid', 'REAL NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'purchases', 'payment_mode', "TEXT NOT NULL DEFAULT 'cash'");
  addColumnIfMissing(db, 'purchases', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'purchases', 'deleted_by', 'INTEGER');

  addColumnIfMissing(db, 'purchase_items', 'cost_includes_gst', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'purchase_items', 'gst_rate', 'REAL NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'purchase_items', 'unit_cost_excl_gst', 'REAL NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'purchase_items', 'mrp', 'REAL NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'purchase_items', 'selling_price', 'REAL NOT NULL DEFAULT 0');

  addColumnIfMissing(db, 'sales', 'parent_checkout_id', "TEXT DEFAULT ''");
  addColumnIfMissing(db, 'sales', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'sales', 'deleted_by', 'INTEGER');

  addColumnIfMissing(db, 'sale_items', 'effective_discount_pct', 'REAL NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'sale_items', 'lot_bill_type', "TEXT DEFAULT ''");

  addColumnIfMissing(db, 'employee_attendance', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'employee_attendance', 'deleted_by', 'INTEGER');

  rebuildSalesReturnsIfNeeded(db);
  rebuildReturnItemsIfNeeded(db);
  upgradeCheckConstraintsIfNeeded(db);

  addColumnIfMissing(db, 'sales_returns', 'is_manual', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'sales_returns', 'discount_carried_pct', 'REAL NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'sales_returns', 'original_mrp', 'REAL NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'sales_returns', 'deleted_at', 'TEXT');
  addColumnIfMissing(db, 'sales_returns', 'deleted_by', 'INTEGER');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_variants_barcode ON product_variants(barcode);
    CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants(product_id);
    CREATE INDEX IF NOT EXISTS idx_pieces_barcode ON product_pieces(piece_barcode);
    CREATE INDEX IF NOT EXISTS idx_pieces_variant ON product_pieces(variant_id);
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
    CREATE INDEX IF NOT EXISTS idx_sales_invoice_no ON sales(invoice_no);
    CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales(created_at);
    CREATE INDEX IF NOT EXISTS idx_sales_customer_phone ON sales(customer_phone);
    CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_variant ON stock_movements(variant_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON stock_movements(created_at);
    CREATE INDEX IF NOT EXISTS idx_returns_sale ON sales_returns(sale_id);
    CREATE INDEX IF NOT EXISTS idx_returns_created ON sales_returns(created_at);
    CREATE INDEX IF NOT EXISTS idx_credit_ledger_phone ON store_credit_ledger(phone);
    CREATE INDEX IF NOT EXISTS idx_commissions_emp ON commissions(employee_id);
    CREATE INDEX IF NOT EXISTS idx_emp_tx_emp ON employee_transactions(employee_id);
    CREATE INDEX IF NOT EXISTS idx_whatsapp_sale ON whatsapp_log(sale_id);
    CREATE INDEX IF NOT EXISTS idx_stock_lots_variant ON stock_lots(variant_id, bill_type);
    CREATE INDEX IF NOT EXISTS idx_sale_item_lots_item ON sale_item_lots(sale_item_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, created_at);
    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
  `);

  const v2Done = db
    .prepare(`SELECT value FROM settings WHERE key = 'migration_v2_done'`)
    .get();
  if (!v2Done) {
    const tx = db.transaction(() => {
      const existingBillTypeRow = db
        .prepare(`SELECT value FROM settings WHERE key = 'existing_stock_bill_type'`)
        .get();
      const openingBillType = existingBillTypeRow?.value === 'estimate' ? 'estimate' : 'gst';

      const pastSuppliers = db
        .prepare(`SELECT DISTINCT TRIM(supplier_name) AS sname, supplier_phone FROM purchases WHERE TRIM(supplier_name) != ''`)
        .all();
      const insSup = db.prepare(`INSERT OR IGNORE INTO suppliers (name, phone) VALUES (?, ?)`);
      for (const s of pastSuppliers) {
        insSup.run(s.sname, s.supplier_phone || '');
      }
      db.prepare(
        `UPDATE purchases SET supplier_id = (SELECT id FROM suppliers WHERE LOWER(name) = LOWER(TRIM(purchases.supplier_name)) LIMIT 1) WHERE supplier_id IS NULL`
      ).run();

      const variantsWithStock = db
        .prepare(
          `SELECT pv.* FROM product_variants pv
           WHERE pv.stock_qty > 0
             AND NOT EXISTS (SELECT 1 FROM stock_lots sl WHERE sl.variant_id = pv.id)`
        )
        .all();
      const insLot = db.prepare(`
        INSERT INTO stock_lots (product_id, variant_id, bill_type, qty_in, qty_remaining, unit_cost, purchase_date, is_opening)
        VALUES (?, ?, ?, ?, ?, ?, date('now', 'localtime'), 1)
      `);
      for (const v of variantsWithStock) {
        insLot.run(v.product_id, v.id, openingBillType, v.stock_qty, v.stock_qty, v.cost_price || 0);
      }

      const lw = db.prepare(`SELECT value FROM settings WHERE key = 'label_width_mm'`).get();
      const lh = db.prepare(`SELECT value FROM settings WHERE key = 'label_height_mm'`).get();
      if (lw?.value === '50' && lh?.value === '25') {
        const upSetting = db.prepare(
          `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        );
        upSetting.run('label_width_mm', '35');
        upSetting.run('label_height_mm', '15');
        upSetting.run('label_paper_width_mm', '75');
        upSetting.run('label_gap_mm', '3');
        upSetting.run('label_vertical_gap_mm', '3');
        upSetting.run('label_margin_left_mm', '1');
        upSetting.run('label_margin_top_mm', '0.5');
        upSetting.run('label_dpi', '203');
        upSetting.run('label_show_shop_name', 'false');
      }

      db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('migration_v2_done', 'true')`).run();
    });
    tx();
  }

  db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_version', ?)`).run(
    getPackageVersion()
  );
}

module.exports = { runMigrations, hasColumn, addColumnIfMissing };
