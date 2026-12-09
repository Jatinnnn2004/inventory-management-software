const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');
const { seedDatabase } = require('../src/db/seed');

test('Audit Verification: Role Guards, Security, Estimate->GST, Return Ratio, GST Totals, Policies & Window', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  let adminToken = adminLogin.data.token;

  // Change admin password, re-run seedDatabase(), and confirm password is NOT reset
  await srv.request('POST', '/api/auth/change-password', {
    token: adminToken,
    body: { currentPassword: 'admin123', newPassword: 'CustomAdminPassword99' },
  });

  seedDatabase(getDb());
  const oldLoginAfterSeed = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  assert.equal(oldLoginAfterSeed.status, 401);

  const newLoginAfterSeed = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'CustomAdminPassword99' },
  });
  assert.equal(newLoginAfterSeed.status, 200);
  adminToken = newLoginAfterSeed.data.token;

  // Create staff user
  await srv.request('POST', '/api/auth/users', {
    token: adminToken,
    body: { username: 'audit_staff', password: 'staffPassword1', full_name: 'Audit Staff', role: 'staff' },
  });
  const staffLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'audit_staff', password: 'staffPassword1' },
  });
  const staffToken = staffLogin.data.token;

  await t.test('Point 1: Staff gets 403 on admin routes, allowed on Inventory/POS/WhatsApp when permitted, and restore validates file', async () => {
    const blockedCalls = [
      ['GET', '/api/auth/users'],
      ['GET', '/api/settings'],
      ['PUT', '/api/settings', { settings: { shop_name: 'Hack' } }],
      ['GET', '/api/purchases'],
      ['GET', '/api/sales'],
      ['POST', '/api/sales/retry-failed-whatsapp'],
      ['PUT', '/api/whatsapp/config', { whatsapp_auto_send: false }],
      ['GET', '/api/sales-returns'],
      ['GET', '/api/customers'],
      ['GET', '/api/employees'],
      ['GET', '/api/reports/dashboard'],
      ['GET', '/api/reports/sales'],
      ['GET', '/api/import-export/export/products'],
      ['GET', '/api/import-export/backup'],
    ];

    for (const [method, url, body] of blockedCalls) {
      const r = await srv.request(method, url, { token: staffToken, body });
      assert.equal(r.status, 403, `Expected 403 for staff on ${method} ${url}, got ${r.status}`);
    }

    // Staff allowed on Inventory & Labels when staff_can_view/add_inventory is true (default), with cost stripped
    assert.equal((await srv.request('GET', '/api/products', { token: staffToken })).status, 200);
    assert.equal((await srv.request('POST', '/api/labels/pdf', { token: staffToken, body: { items: [] } })).status, 400);

    // Disable staff inventory toggles -> 403 on products & labels
    await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { staff_can_view_inventory: 'false', staff_can_add_inventory: 'false' } },
    });
    assert.equal((await srv.request('GET', '/api/products', { token: staffToken })).status, 403);
    assert.equal((await srv.request('POST', '/api/products', { token: staffToken, body: { name: 'X' } })).status, 403);
    assert.equal((await srv.request('POST', '/api/labels/pdf', { token: staffToken, body: { items: [] } })).status, 403);
    await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { staff_can_view_inventory: 'true', staff_can_add_inventory: 'true' } },
    });

    // Staff allowed on POS, WhatsApp, and public billing settings
    assert.equal((await srv.request('GET', '/api/settings/public', { token: staffToken })).status, 200);
    assert.equal((await srv.request('GET', '/api/sales/pos-meta', { token: staffToken })).status, 200);
    assert.equal((await srv.request('GET', '/api/whatsapp/status', { token: staffToken })).status, 200);

    // Restore rejects non-SQLite file with 400 (and rejects staff with 403)
    const badForm = new FormData();
    badForm.append('backup', new Blob(['not-a-sqlite-file']), 'fake.db');
    const staffRestore = await fetch(`${srv.baseUrl}/api/import-export/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${staffToken}` },
      body: badForm,
    });
    assert.equal(staffRestore.status, 403);

    const badForm2 = new FormData();
    badForm2.append('backup', new Blob(['not-a-sqlite-file']), 'fake.db');
    const adminBadRestore = await fetch(`${srv.baseUrl}/api/import-export/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: badForm2,
    });
    assert.equal(adminBadRestore.status, 400);
  });

  await t.test('Point 2: Login endpoint is rate-limited after repeated failed attempts', async () => {
    let lastStatus = 0;
    for (let i = 0; i < 12; i += 1) {
      const r = await srv.request('POST', '/api/auth/login', {
        body: { username: 'ratelimit_probe_user', password: 'wrong' },
      });
      lastStatus = r.status;
    }
    assert.equal(lastStatus, 429);
  });

  await t.test('Point 6: Estimate -> GST conversion does not deduct stock twice and issues INV- invoice_no', async () => {
    const types = (await srv.request('GET', '/api/settings/product-types', { token: adminToken })).data.productTypes;
    const jew = types.find((x) => x.slug === 'jewellery');

    const prod = await srv.request('POST', '/api/products', {
      token: adminToken,
      body: { product_type_id: jew.id, name: 'Gold Plated Ring', bill_type: 'estimate', mrp: 500, selling_price: 500, cost_price: 200, stock_qty: 10 },
    });
    const variantId = prod.data.product.variants[0].id;

    const est = await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: { bill_type: 'estimate', payment_mode: 'cash', items: [{ variant_id: variantId, qty: 2 }] },
    });
    assert.equal(est.status, 201);
    assert.match(est.data.sale.invoice_no, /^EST-\d{8}-\d{4}$/);

    const db = getDb();
    assert.equal(db.prepare(`SELECT stock_qty FROM product_variants WHERE id = ?`).get(variantId).stock_qty, 8);

    const conv = await srv.request('POST', `/api/sales/${est.data.sale.id}/convert-to-gst`, { token: adminToken });
    assert.equal(conv.status, 200);
    assert.equal(conv.data.sale.bill_type, 'gst');
    assert.match(conv.data.sale.invoice_no, /^INV-\d{8}-\d{4}$/);
    assert.notEqual(conv.data.sale.invoice_no, est.data.sale.invoice_no);
    // Stock must STILL be 8 (not deducted twice!)
    assert.equal(db.prepare(`SELECT stock_qty FROM product_variants WHERE id = ?`).get(variantId).stock_qty, 8);
    assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM stock_movements WHERE variant_id = ? AND movement_type = 'sale'`).get(variantId).c, 1);
  });

  await t.test('Point 7 & 8: Staff return setting default off; Return with exchange credit; GST totals vs grand total; Per-type policy & window', async () => {
    const db = getDb();
    const setting = db.prepare(`SELECT value FROM settings WHERE key = 'allow_staff_returns_with_admin_pin'`).get();
    assert.equal(setting.value, 'false');

    const types = (await srv.request('GET', '/api/settings/product-types', { token: adminToken })).data.productTypes;
    const cosType = types.find((x) => x.slug === 'cosmetics'); // allowed, 18%
    const ugType = types.find((x) => x.slug === 'undergarments'); // exchange_only, slab 5%/18%

    // Create a no_return type for policy test
    const noRetTypeRes = await srv.request('POST', '/api/settings/product-types', {
      token: adminToken,
      body: { name: 'Innerwear Clearance', barcode_prefix: 'IC', default_gst_pct: 5, return_policy: 'no_return', return_window_days: 3 },
    });
    const noRetType = noRetTypeRes.data.productType;

    const empRes = await srv.request('POST', '/api/employees', {
      token: adminToken,
      body: { name: 'Pooja', commission_type: 'percent_all', commission_pct: 10 },
    });
    const empId = empRes.data.employee.id;

    const pCos = (await srv.request('POST', '/api/products', {
      token: adminToken,
      body: { product_type_id: cosType.id, name: 'Lip Balm', barcode: '8901111222333', cost_price: 100, mrp: 236, selling_price: 236, stock_qty: 10 },
    })).data.product.variants[0];

    const pUg = (await srv.request('POST', '/api/products', {
      token: adminToken,
      body: { product_type_id: ugType.id, name: 'Lace Bra', cost_price: 400, mrp: 1050, selling_price: 1050, variants: [{ size: '34B', colour: 'Red', stock_qty: 10 }] },
    })).data.product.variants[0];

    const pNoRet = (await srv.request('POST', '/api/products', {
      token: adminToken,
      body: { product_type_id: noRetType.id, name: 'Sale Briefs', cost_price: 50, mrp: 105, selling_price: 105, stock_qty: 10 },
    })).data.product.variants[0];

    // Check GST totals vs grand total (multi-rate: 236 @ 18% -> 200+36; 1050 @ 5% -> 1000+50)
    const multiSale = (await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        billing_state: 'local',
        customer_phone: '9812345678',
        salesperson_id: empId,
        payment_mode: 'cash',
        items: [
          { variant_id: pCos.id, qty: 1 },
          { variant_id: pUg.id, qty: 1 },
          { variant_id: pNoRet.id, qty: 1 },
        ],
      },
    })).data.sale;
    // Total = 236 + 1050 + 105 = 1391; Taxable = 200 + 1000 + 100 = 1300; GST = 36 + 50 + 5 = 91
    assert.equal(multiSale.grand_total, 1391);
    assert.equal(multiSale.taxable_amount, 1300);
    assert.equal(multiSale.total_gst, 91);
    assert.equal(multiSale.cgst_amount + multiSale.sgst_amount, multiSale.total_gst);
    assert.equal(multiSale.taxable_amount + multiSale.total_gst, multiSale.grand_total - multiSale.round_off);

    // Seed 200 store credit for customer 919800099999
    await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: { bill_type: 'gst', customer_phone: '9800099999', payment_mode: 'cash', items: [{ variant_id: pUg.id, qty: 1 }] },
    });
    const cust = db.prepare(`SELECT id FROM customers WHERE phone = '919800099999'`).get();
    await srv.request('POST', `/api/customers/${cust.id}/adjust-credit`, {
      token: adminToken,
      body: { amount_change: 200, note: 'Test credit' },
    });

    // Customer buys pUg (1050) using 200 credit -> 850 cash
    const comboSale = (await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        customer_phone: '9800099999',
        apply_exchange_credit: true,
        salesperson_id: empId,
        payment_mode: 'cash',
        items: [{ variant_id: pUg.id, qty: 1 }],
      },
    })).data.sale;
    assert.equal(comboSale.exchange_credit_used, 200);
    assert.equal(comboSale.net_paid, 850);

    const comboItem = (await srv.request('GET', `/api/sales/${comboSale.id}`, { token: adminToken })).data.items[0];
    // Return item -> refunds 1050 paid total (credit + cash)
    const comboRet = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: {
        sale_id: comboSale.id,
        sale_item_id: comboItem.id,
        qty: 1,
        return_type: 'usage',
        refund_method: 'exchange',
        customer_phone: '9800099999',
      },
    });
    assert.equal(comboRet.status, 201);
    assert.equal(comboRet.data.salesReturn.refund_amount, 1050);

    // Per-type policy: no_return blocked without override, allowed with admin_override
    const multiItems = (await srv.request('GET', `/api/sales/${multiSale.id}`, { token: adminToken })).data.items;
    const noRetItem = multiItems.find((i) => i.variant_id === pNoRet.id);
    const cosItem = multiItems.find((i) => i.variant_id === pCos.id);

    const noRetFail = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: { sale_id: multiSale.id, sale_item_id: noRetItem.id, qty: 1, return_type: 'usage', refund_method: 'refund' },
    });
    assert.equal(noRetFail.status, 400);

    // Return window: backdate multiSale by 10 days -> cosmetics (window 3 days) blocked without override
    db.prepare(`UPDATE sales SET created_at = datetime('now', '-10 days', 'localtime') WHERE id = ?`).run(multiSale.id);
    const expiredFail = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: { sale_id: multiSale.id, sale_item_id: cosItem.id, qty: 1, return_type: 'usage', refund_method: 'refund' },
    });
    assert.equal(expiredFail.status, 400);
    assert.match(expiredFail.data.error, /window/i);

    // Admin override succeeds even past window
    const overrideOk = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: { sale_id: multiSale.id, sale_item_id: cosItem.id, qty: 1, return_type: 'usage', refund_method: 'refund', admin_override: true },
    });
    assert.equal(overrideOk.status, 201);
  });
});
