const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');

test('Phase 5: Sales Returns / Exchanges, Policy, Credit Ledger, Commission Claw-back & Fixes', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  const adminToken = adminLogin.data.token;

  // Test legacy pre-switch % commission claw-back compatibility by setting switch date in the future
  await srv.request('PUT', '/api/settings', {
    token: adminToken,
    body: { settings: { commission_new_rule_from: '2099-01-01' } },
  });

  // Create employee with 5% commission
  const empRes = await srv.request('POST', '/api/employees', {
    token: adminToken,
    body: {
      name: 'Neha Sales',
      phone: '9988776655',
      commission_type: 'percent_all',
      commission_pct: 5,
    },
  });
  const empId = empRes.data.employee.id;

  const typesRes = await srv.request('GET', '/api/settings/product-types', { token: adminToken });
  const ugType = typesRes.data.productTypes.find((x) => x.slug === 'undergarments');

  // Create undergarment with 2 size/colour variants
  const prodRes = await srv.request('POST', '/api/products', {
    token: adminToken,
    body: {
      product_type_id: ugType.id,
      name: 'Silk Touch Bra',
      cost_price: 400,
      mrp: 1000,
      selling_price: 1000,
      variants: [
        { size: '34B', colour: 'Black', stock_qty: 5 },
        { size: '36B', colour: 'Black', stock_qty: 5 },
      ],
    },
  });
  const v34 = prodRes.data.product.variants[0];
  const v36 = prodRes.data.product.variants[1];

  // Create sale of 2 qty of 34B Black by Neha
  const saleRes = await srv.request('POST', '/api/sales', {
    token: adminToken,
    body: {
      bill_type: 'gst',
      customer_name: 'Meera',
      customer_phone: '9800011122',
      salesperson_id: empId,
      payment_mode: 'cash',
      items: [{ variant_id: v34.id, qty: 2 }],
    },
  });
  assert.equal(saleRes.status, 201);
  const sale = saleRes.data.sale;

  const saleDetail = await srv.request('GET', `/api/sales/${sale.id}`, { token: adminToken });
  const saleItem = saleDetail.data.items[0];

  await t.test('Enforces integer qty, exchange_only policy, usage stock restore, and commission claw-back', async () => {
    // Reject decimal qty
    const badQty = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: {
        sale_id: sale.id,
        sale_item_id: saleItem.id,
        qty: 1.5,
        return_type: 'usage',
        refund_method: 'exchange',
        customer_phone: '9800011122',
      },
    });
    assert.equal(badQty.status, 400);

    // Reject cash refund on exchange_only undergarments
    const badPolicy = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: {
        sale_id: sale.id,
        sale_item_id: saleItem.id,
        qty: 1,
        return_type: 'usage',
        refund_method: 'refund',
      },
    });
    assert.equal(badPolicy.status, 400);

    // Valid usage exchange return to a DIFFERENT phone number (tests phone bug fix!)
    const retRes = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: {
        sale_id: sale.id,
        sale_item_id: saleItem.id,
        qty: 1,
        return_type: 'usage',
        refund_method: 'exchange',
        customer_phone: '9899900011',
        customer_name: 'Meera Alt',
        reason: 'Size exchange 34B -> 36B',
      },
    });
    assert.equal(retRes.status, 201);
    const ret = retRes.data.salesReturn;
    assert.equal(ret.refund_amount, 1000);
    assert.equal(ret.commission_clawback, 50); // 5% of 1000

    const db = getDb();
    // Stock restored for 34B (5 - 2 + 1 = 4)
    const v34After = db.prepare(`SELECT stock_qty FROM product_variants WHERE id = ?`).get(v34.id);
    assert.equal(v34After.stock_qty, 4);

    // Credit added to 919899900011
    const cred = db.prepare(`SELECT balance FROM customer_credits WHERE phone = '919899900011'`).get();
    assert.equal(cred.balance, 1000);

    // Legacy employee_transactions records sale (+100) and clawback (-50) -> net 50 when switch date is in future
    const legNet1 = db
      .prepare(`SELECT COALESCE(SUM(amount), 0) AS net FROM employee_transactions WHERE employee_id = ? AND type = 'commission'`)
      .get(empId).net;
    assert.equal(legNet1, 50);

    // Return slip PDF works
    const slipRes = await srv.request('GET', `/api/sales-returns/${ret.id}/slip-pdf`, {
      token: adminToken,
    });
    assert.equal(slipRes.status, 200);
    assert.equal(slipRes.data.subarray(0, 4).toString(), '%PDF');

    // Replacement POS sale for 36B uses exchange credit and links replacement_sale_id
    const repSaleRes = await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        customer_name: 'Meera Alt',
        customer_phone: '9899900011',
        from_return_id: ret.id,
        apply_exchange_credit: true,
        payment_mode: 'cash',
        items: [{ variant_id: v36.id, qty: 1 }],
      },
    });
    assert.equal(repSaleRes.status, 201);
    assert.equal(repSaleRes.data.sale.exchange_credit_used, 1000);
    assert.equal(repSaleRes.data.sale.net_paid, 0);

    // Verify replacement_invoice_no is populated in GET /api/sales-returns
    const listRet = await srv.request('GET', '/api/sales-returns', { token: adminToken });
    assert.equal(listRet.data.returns[0].replacement_invoice_no, repSaleRes.data.sale.invoice_no);

    // Delete MUST be blocked because customer already spent the 1000 credit!
    const blockedDel = await srv.request('DELETE', `/api/sales-returns/${ret.id}`, {
      token: adminToken,
    });
    assert.equal(blockedDel.status, 400);
    assert.match(blockedDel.data.error, /already be spent|only has/i);
  });

  await t.test('Deleting unspent return reverses stock, credit on return phone, AND commission claw-back', async () => {
    const ret2 = await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: {
        sale_id: sale.id,
        sale_item_id: saleItem.id,
        qty: 1,
        return_type: 'usage',
        refund_method: 'exchange',
        customer_phone: '9877766655',
        reason: 'Test delete reversal',
      },
    });
    assert.equal(ret2.status, 201);

    const delRes = await srv.request('DELETE', `/api/sales-returns/${ret2.data.salesReturn.id}`, {
      token: adminToken,
    });
    assert.equal(delRes.status, 200);

    const db = getDb();
    const credAfter = db.prepare(`SELECT balance FROM customer_credits WHERE phone = '919877766655'`).get();
    assert.equal(credAfter.balance, 0);

    // Commission claw-back for ret2 was reversed cleanly
    const legNetAfter = db
      .prepare(`SELECT COALESCE(SUM(amount), 0) AS net FROM employee_transactions WHERE employee_id = ? AND type = 'commission'`)
      .get(empId).net;
    assert.equal(legNetAfter, 50);
  });
});
