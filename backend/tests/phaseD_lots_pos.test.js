const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');

test('Phase D (Changes 4 & 5): Merged Purchase, Stock Lots FIFO, Auto Bill Type & Mixed-Cart Split', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'admin123' },
    })
  ).data.token;

  await srv.request('POST', '/api/auth/users', {
    token: adminToken,
    body: { username: 'posstaff', password: 'StaffPassword1', full_name: 'POS Staff', role: 'staff' },
  });
  const staffToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'posstaff', password: 'StaffPassword1' },
    })
  ).data.token;

  const types = (await srv.request('GET', '/api/settings/public', { token: adminToken })).data.productTypes;
  const cos = types.find((x) => x.slug === 'cosmetics');
  const jew = types.find((x) => x.slug === 'jewellery');

  let cosVariantId;
  let estVariantId;

  await t.test('Merged purchase creates product, purchase, stock_lots (excl GST), and stock_movements in one call', async () => {
    const res = await srv.request('POST', '/api/purchases/merged', {
      token: adminToken,
      body: {
        supplier_name: 'Shree Traders',
        supplier_phone: '9811122233',
        supplier_invoice_no: 'ST-901',
        bill_type: 'gst',
        payment_status: 'paid',
        payment_mode: 'upi',
        lines: [
          {
            product_type_id: cos.id,
            name: 'Lakme Face Serum',
            barcode: '8901234000011',
            qty: 2,
            cost_price: 236,
            cost_includes_gst: true,
            purchase_gst_rate: 18,
            mrp: 499,
            selling_price: 450,
          },
        ],
      },
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.purchase.bill_type, 'gst');
    assert.equal(res.data.purchase.supplier_name, 'Shree Traders');
    cosVariantId = res.data.products[0].variants[0].id;

    // Restock same cosmetic on a second GST lot with different cost (150) for FIFO check
    const restockRes = await srv.request('POST', '/api/purchases/merged', {
      token: adminToken,
      body: {
        supplier_name: 'Shree Traders',
        bill_type: 'gst',
        lines: [
          {
            variant_id: cosVariantId,
            qty: 3,
            cost_price: 150,
            cost_includes_gst: false,
          },
        ],
      },
    });
    assert.equal(restockRes.status, 201);

    const db = getDb();
    const lots = db
      .prepare(`SELECT * FROM stock_lots WHERE variant_id = ? ORDER BY id ASC`)
      .all(cosVariantId);
    assert.equal(lots.length, 2);
    assert.equal(lots[0].unit_cost, 200);
    assert.equal(lots[0].qty_in, 2);
    assert.equal(lots[1].unit_cost, 150);
    assert.equal(lots[1].qty_in, 3);
    assert.equal(db.prepare(`SELECT stock_qty FROM product_variants WHERE id = ?`).get(cosVariantId).stock_qty, 5);
  });

  await t.test('Staff merged stock add is permitted with write-only cost stripped from response', async () => {
    const supDenied = await srv.request('GET', '/api/purchases/suppliers', { token: staffToken });
    assert.equal(supDenied.status, 403);

    const staffSave = await srv.request('POST', '/api/purchases/merged', {
      token: staffToken,
      body: {
        bill_type: 'estimate',
        lines: [
          {
            product_type_id: jew.id,
            name: 'Estimated Necklace',
            qty: 4,
            cost_price: 180,
            mrp: 500,
            selling_price: 400,
          },
        ],
      },
    });
    assert.equal(staffSave.status, 201);
    assert.equal(staffSave.data.purchase, undefined);
    assert.equal(staffSave.data.products[0].cost_price, undefined);
    assert.equal(staffSave.data.products[0].variants[0].cost_price, undefined);
    estVariantId = staffSave.data.products[0].variants[0].id;

    const lookup = await srv.request('GET', `/api/products/lookup?barcode=${staffSave.data.products[0].variants[0].barcode}`, {
      token: staffToken,
    });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.variant.default_bill_type, 'estimate');
    assert.equal(lookup.data.variant.est_stock, 4);
  });

  await t.test('Default allows staff/admin to override billing preference; optional block_gst_to_estimate setting blocks it; FIFO & mixed split', async () => {
    // When admin enables block_gst_to_estimate = 'true', selling GST stock on Estimated is blocked
    await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { block_gst_to_estimate: 'true' },
    });
    const blockedRes = await srv.request('POST', '/api/sales', {
      token: staffToken,
      body: {
        bill_type: 'estimate',
        payment_mode: 'cash',
        items: [{ variant_id: cosVariantId, qty: 1 }],
      },
    });
    assert.equal(blockedRes.status, 400);
    await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { block_gst_to_estimate: 'false' },
    });

    // FIFO test: Sell 3 units of cosVariant (2 @ cost 200 + 1 @ cost 150 = 550 total cost)
    const fifoSale = await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        payment_mode: 'cash',
        items: [{ variant_id: cosVariantId, qty: 3 }],
      },
    });
    assert.equal(fifoSale.status, 201);
    assert.equal(fifoSale.data.sale.total_cost, 550);

    const db = getDb();
    const lotsAfter = db
      .prepare(`SELECT qty_remaining FROM stock_lots WHERE variant_id = ? ORDER BY id ASC`)
      .all(cosVariantId);
    assert.equal(lotsAfter[0].qty_remaining, 0);
    assert.equal(lotsAfter[1].qty_remaining, 2);

    // Mixed-cart split checkout creates 2 bills (INV- and EST-) in one atomic checkout
    const splitRes = await srv.request('POST', '/api/sales/split-checkout', {
      token: adminToken,
      body: {
        customer_name: 'Meera',
        customer_phone: '9811199988',
        bill_discount_type: 'fixed',
        bill_discount_value: 85,
        gst_payment_mode: 'upi',
        est_payment_mode: 'cash',
        gst_items: [{ variant_id: cosVariantId, qty: 1 }],
        est_items: [{ variant_id: estVariantId, qty: 1 }],
      },
    });
    assert.equal(splitRes.status, 201);
    assert.equal(splitRes.data.sales.length, 2);
    assert.match(splitRes.data.sales[0].invoice_no, /^INV-/);
    assert.equal(splitRes.data.sales[0].bill_type, 'gst');
    assert.match(splitRes.data.sales[1].invoice_no, /^EST-/);
    assert.equal(splitRes.data.sales[1].bill_type, 'estimate');

    // Reports inventory valuation includes gst_cost_valuation & est_cost_valuation
    const invRep = await srv.request('GET', '/api/reports/inventory', { token: adminToken });
    assert.equal(invRep.status, 200);
    assert.ok(invRep.data.summary.gst_cost_valuation > 0);
    assert.ok(invRep.data.summary.est_cost_valuation > 0);

    // By default (block_gst_to_estimate = 'false'), staff can override GST cosmetic onto an Estimated bill
    const overrideRes = await srv.request('POST', '/api/sales', {
      token: staffToken,
      body: {
        bill_type: 'estimate',
        payment_mode: 'cash',
        items: [{ variant_id: cosVariantId, qty: 1 }],
      },
    });
    assert.equal(overrideRes.status, 201);
    assert.equal(overrideRes.data.sale.bill_type, 'estimate');
  });
});
