const path = require('path');
const fs = require('fs');
const bcrypt = require('bcrypt');
const { getDb } = require('./connection');
const { runMigrations } = require('./migrations');
const { ensureRuntimeEnvironment, loadClientConfig, getUploadsDir } = require('../utils/appPaths');

const DEFAULT_SETTINGS = {
  shop_name: 'KRISHNA COLLECTION',
  shop_sub_heading: 'Cosmetics • Artificial Jewellery • Undergarments',
  shop_address_line1: 'Main Market Road',
  shop_address_line2: 'Near City Chowk',
  shop_phone: '',
  shop_gstin: '',
  shop_instagram: '@krishnacollection',
  shop_logo_path: '',
  bill_footer_text: 'No cash refund. Exchange within 3 days with original bill & intact tags.',
  gst_enabled: 'true',
  unique_barcode_per_piece: 'false',
  auto_lock_minutes: '15',
  allow_staff_returns_with_admin_pin: 'false',
  // Change 1: Label printing (35mm x 15mm, 2-up thermal-transfer roll)
  label_width_mm: '35',
  label_height_mm: '15',
  label_columns: '2',
  label_gap_mm: '3',
  label_vertical_gap_mm: '3',
  label_margin_left_mm: '1',
  label_margin_top_mm: '0.5',
  label_dpi: '203',
  label_paper_width_mm: '75',
  label_show_shop_name: 'false',
  label_show_product_name: 'true',
  label_show_size_colour: 'true',
  label_show_barcode_number: 'true',
  label_show_price: 'true',
  generated_barcode_format: 'numeric',
  // Change 2: Admin recovery
  admin_phone: '',
  // Change 3: Staff inventory permissions
  staff_can_view_inventory: 'true',
  staff_can_add_inventory: 'true',
  staff_can_edit_inventory: 'true',
  // Change 4 & 5: Stock lots & bill type rules
  existing_stock_bill_type: 'gst',
  allow_staff_est_to_gst: 'true',
  block_gst_to_estimate: 'false',
  // Change 8: Target-based employee commission
  commission_target_amount: '5000',
  commission_target_reward: '100',
  commission_period: 'monthly',
  commission_include_estimated: 'true',
  commission_new_rule_from: new Date().toISOString().slice(0, 10),
  // WhatsApp
  whatsapp_auto_send: 'true',
  whatsapp_template:
    'Namaste {customer}! Thank you for shopping at {shop}. Your bill {invoice_no} for Rs. {total} is attached.',
  whatsapp_return_template:
    'Namaste {customer}! Your return/credit slip {invoice_no} for Rs. {total} at {shop} is attached.',
  // Packaging, Network & Backups
  allow_lan_access: 'false',
  secondary_backup_dir: '',
  support_phone: '',
};

const DEFAULT_PRODUCT_TYPES = [
  {
    name: 'Cosmetics',
    slug: 'cosmetics',
    has_manufacturer_barcode: 1,
    has_variants: 0,
    barcode_prefix: 'KC',
    default_gst_pct: 18,
    slab_enabled: 0,
    slab_threshold: 2500,
    slab_below_gst: 5,
    slab_above_gst: 18,
    return_policy: 'allowed',
    return_window_days: 3,
    is_active: 1,
    sort_order: 1,
  },
  {
    name: 'Artificial Jewellery',
    slug: 'jewellery',
    has_manufacturer_barcode: 0,
    has_variants: 0,
    barcode_prefix: 'KJ',
    default_gst_pct: 3,
    slab_enabled: 0,
    slab_threshold: 2500,
    slab_below_gst: 5,
    slab_above_gst: 18,
    return_policy: 'exchange_only',
    return_window_days: 3,
    is_active: 1,
    sort_order: 2,
  },
  {
    name: 'Undergarments',
    slug: 'undergarments',
    has_manufacturer_barcode: 0,
    has_variants: 1,
    barcode_prefix: 'KU',
    default_gst_pct: 5,
    slab_enabled: 1,
    slab_threshold: 2500,
    slab_below_gst: 5,
    slab_above_gst: 18,
    return_policy: 'exchange_only',
    return_window_days: 3,
    is_active: 1,
    sort_order: 3,
  },
];

function seedDatabase(db = getDb(), options = {}) {
  ensureRuntimeEnvironment();
  runMigrations(db);

  // Merge client white-label config onto defaults only for first-run INSERT OR IGNORE
  const clientCfg = options.clientConfig || loadClientConfig();
  const initialSettings = { ...DEFAULT_SETTINGS };
  if (clientCfg) {
    for (const key of [
      'shop_name',
      'shop_sub_heading',
      'shop_address_line1',
      'shop_address_line2',
      'shop_phone',
      'shop_gstin',
      'shop_instagram',
      'bill_footer_text',
      'support_phone',
    ]) {
      if (clientCfg[key] !== undefined && clientCfg[key] !== null) {
        initialSettings[key] = String(clientCfg[key]);
      }
    }
    const clientLogo = path.join(clientCfg._dir || '', 'logo.png');
    if (fs.existsSync(clientLogo)) {
      const existingLogo = db.prepare(`SELECT value FROM settings WHERE key = 'shop_logo_path'`).get();
      if (!existingLogo || !existingLogo.value) {
        try {
          const uploadsDir = getUploadsDir();
          fs.mkdirSync(uploadsDir, { recursive: true });
          fs.copyFileSync(clientLogo, path.join(uploadsDir, 'shop-logo-client.png'));
          initialSettings.shop_logo_path = '/uploads/shop-logo-client.png';
        } catch {
          // ignore logo copy errors in restricted environments
        }
      }
    }
  }

  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)`
  );
  for (const [key, value] of Object.entries(initialSettings)) {
    insertSetting.run(key, value);
  }

  const insertType = db.prepare(`
    INSERT OR IGNORE INTO product_types (
      name, slug, has_manufacturer_barcode, has_variants, barcode_prefix,
      default_gst_pct, slab_enabled, slab_threshold, slab_below_gst, slab_above_gst,
      return_policy, return_window_days, is_active, sort_order
    ) VALUES (
      @name, @slug, @has_manufacturer_barcode, @has_variants, @barcode_prefix,
      @default_gst_pct, @slab_enabled, @slab_threshold, @slab_below_gst, @slab_above_gst,
      @return_policy, @return_window_days, @is_active, @sort_order
    )
  `);
  for (const pt of DEFAULT_PRODUCT_TYPES) {
    insertType.run(pt);
  }

  const existingAdmin = db
    .prepare(`SELECT id FROM users WHERE username = 'admin'`)
    .get();
  if (!existingAdmin) {
    const adminPassword = options.adminPassword || process.env.DEFAULT_ADMIN_PASSWORD || 'admin123';
    const hash = bcrypt.hashSync(adminPassword, 10);
    db.prepare(`
      INSERT INTO users (username, password_hash, full_name, role, must_change_password, is_active)
      VALUES ('admin', ?, 'Shop Admin', 'admin', 1, 1)
    `).run(hash);
  }
}

if (require.main === module) {
  seedDatabase();
  console.log('Database seeded successfully (default admin: admin / admin123).');
}

module.exports = {
  seedDatabase,
  DEFAULT_SETTINGS,
  DEFAULT_PRODUCT_TYPES,
};
