const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');

test('Phase E (Changes 6 & 7): Returns carry original discount %, restore original lot, admin manual return & zero loyalty refs', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'admin123' },
    })
  ).data.token;

  await srv.request('POST', '/api/auth/users', {
    token: adminToken,
    body: { username: 'retstaff', password: 'StaffPassword1', full_name: 'Staff', role: 'staff' },
  });
  const staffToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'retstaff', password: 'StaffPassword1' },
    })
  ).data.token;

  const types = (await srv.request('GET', '/api/settings/public', { token: adminToken })).data.productTypes;
  const cos = types.find((x) => x.slug === 'cosmetics');

  // Create item via merged purchase (lot 1: 3 pcs @ MRP 1000 / Sell 1000 / Cost 500)
  const purRes = await srv.request('POST', '/api/purchases/merged', {
    token: adminToken,
    body: {
      supplier_name: 'Cosmo Supplier',
      bill_type: 'gst',
      lines: [
        {
          product_type_id: cos.id,
          name: 'Skin Serum',
          barcode: '8909999000111',
          qty: 3,
          cost_price: 500,
          mrp: 1000,
          selling_price: 1000,
        },
      ],
    },
  });
  const variantId = purRes.data.products[0].variants[0].id;
  const db = getDb();
  const lotId = db.prepare(`SELECT id FROM stock_lots WHERE variant_id = ?`).get(variantId).id;

  // Sell 1 unit with 10% item discount -> customer paid ₹900
  const saleRes = await srv.request('POST', '/api/sales', {
    token: adminToken,
    body: {
      bill_type: 'gst',
      customer_name: 'Neha',
      customer_phone: '9876500001',
      payment_mode: 'cash',
      items: [{ variant_id: variantId, qty: 1, discount_type: 'percent', discount_value: 10 }],
    },
  });
  assert.equal(saleRes.status, 201);
  const sale = saleRes.data.sale;
  assert.equal(sale.grand_total, 900);
  assert.equal(db.prepare(`SELECT qty_remaining FROM stock_lots WHERE id = ?`).get(lotId).qty_remaining, 2);

  await t.test('Search sale by phone & return carries 10% discount -> refunds ₹900 & restores exact lot', async () => {
    const searchRes = await srv.request('GET', '/api/sales/search-for-return?q=9876500001', {
      token: adminToken,
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.sales.length, 1);
    assert.equal(searchRes.data.sales[0].id, sale.id);

    const detail = await srv.request('GET', `/api/sales/${sale.id}`, { token: adminToken });
    const saleItemId = detail.data.items[0].id;

    // Update current product MRP to 1200 to prove return uses original sale MRP & 10% carried discount (not today's MRP)
    db.prepare(`UPDATE product_variants SET mrp = 1200, selling_price = 1200 WHERE id = ?`).run(variantId);

    const retRes = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: {
        sale_id: sale.id,
        sale_item_id: saleItemId,
        qty: 1,
        return_type: 'usage',
        refund_method: 'refund',
        reason: 'Customer allergic',
      },
    });
    assert.equal(retRes.status, 201);
    assert.equal(retRes.data.salesReturn.refund_amount, 900);
    assert.equal(retRes.data.salesReturn.discount_carried_pct, 10);
    assert.equal(retRes.data.salesReturn.original_mrp, 1000);

    // Exact stock_lots row restored back to 3
    assert.equal(db.prepare(`SELECT qty_remaining FROM stock_lots WHERE id = ?`).get(lotId).qty_remaining, 3);

    // Return slip PDF generates cleanly
    const slip = await srv.request('GET', `/api/sales-returns/${retRes.data.salesReturn.id}/slip-pdf`, {
      token: adminToken,
    });
    assert.equal(slip.status, 200);
    assert.equal(slip.data.subarray(0, 4).toString(), '%PDF');
  });

  await t.test('Admin-only manual return when phone/sale not found records audit log; staff blocked', async () => {
    const staffManual = await srv.request('POST', '/api/sales-returns/manual', {
      token: staffToken,
      body: { refund_amount: 500, reason: 'Unbilled return', refund_method: 'exchange', customer_phone: '9911223344' },
    });
    assert.equal(staffManual.status, 403);

    const adminManual = await srv.request('POST', '/api/sales-returns/manual', {
      token: adminToken,
      body: {
        refund_amount: 500,
        reason: 'Old bill not found in system',
        refund_method: 'exchange',
        customer_name: 'Rekha',
        customer_phone: '9911223344',
      },
    });
    assert.equal(adminManual.status, 201);
    assert.equal(adminManual.data.salesReturn.is_manual, 1);
    assert.equal(adminManual.data.salesReturn.refund_amount, 500);

    const audit = db
      .prepare(`SELECT * FROM audit_logs WHERE action = 'manual_return_created' AND entity_id = ?`)
      .get(String(adminManual.data.salesReturn.id));
    assert.ok(audit);
  });

  await t.test('Zero active loyalty references remain outside DB schema/migration compatibility', () => {
    const checkDirs = [
      path.join(__dirname, '..', 'src', 'routes'),
      path.join(__dirname, '..', 'src', 'utils'),
      path.join(__dirname, '..', '..', 'frontend', 'src'),
    ];
    const matches = [];
    const scanDir = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scanDir(full);
        else if (/\.(js|jsx)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          if (/loyalty/i.test(text)) matches.push(full);
        }
      }
    };
    for (const d of checkDirs) scanDir(d);
    assert.deepEqual(matches, [], `Unexpected loyalty references left in: ${matches.join(', ')}`);
  });
});
