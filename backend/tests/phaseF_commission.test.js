const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');

test('Phase F (Change 8): Target-based Employee Commission (12400 -> Rs 200, Return reduces original period, Paid-period adjustment)', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'admin123' },
    })
  ).data.token;

  const empRes = await srv.request('POST', '/api/employees', {
    token: adminToken,
    body: { name: 'Kavita Target', phone: '9811100022', role_title: 'Senior Sales' },
  });
  assert.equal(empRes.status, 201);
  const empId = empRes.data.employee.id;

  const types = (await srv.request('GET', '/api/settings/public', { token: adminToken })).data.productTypes;
  const cos = types.find((x) => x.slug === 'cosmetics');

  const prod = await srv.request('POST', '/api/products', {
    token: adminToken,
    body: {
      product_type_id: cos.id,
      name: 'Luxury Serum Kit',
      barcode: '8901122334455',
      cost_price: 500,
      mrp: 3100,
      selling_price: 3100,
      stock_qty: 20,
    },
  });
  const variantId = prod.data.product.variants[0].id;
  const db = getDb();

  // Sell 4 units @ 3100 = Rs 12,400 net sales -> 2 full targets of 5000 = Rs 200 commission; Rs 2600 more for next 100
  const saleRes = await srv.request('POST', '/api/sales', {
    token: adminToken,
    body: {
      bill_type: 'gst',
      salesperson_id: empId,
      payment_mode: 'cash',
      items: [{ variant_id: variantId, qty: 4 }],
    },
  });
  assert.equal(saleRes.status, 201);
  const sale = saleRes.data.sale;
  assert.equal(sale.grand_total, 12400);

  // Confirm NO legacy per-sale % commission row was inserted
  assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM commissions WHERE sale_id = ?`).get(sale.id).c, 0);

  const rep1 = await srv.request('GET', '/api/employees/commission-report', { token: adminToken });
  assert.equal(rep1.status, 200);
  const row1 = rep1.data.report.find((r) => r.employee_id === empId);
  assert.equal(row1.net_sales, 12400);
  assert.equal(row1.targets_reached, 2);
  assert.equal(row1.commission_earned, 200);
  assert.equal(row1.net_payable, 200);
  assert.equal(row1.progress_text, 'Rs 2600 more to reach the next Rs 100');

  // Mark current period as Paid
  const payRes = await srv.request('POST', '/api/employees/commission-periods/pay', {
    token: adminToken,
    body: {
      employee_id: empId,
      period_key: row1.period_key,
      period_type: row1.period_type,
      paid_at: '2026-12-09',
    },
  });
  assert.equal(payRes.status, 200);
  assert.equal(payRes.data.period.status, 'paid');

  // Return 1 unit (Rs 3100) from that Paid period -> net sales drops from 12400 (2 targets) to 9300 (1 target -> 100), so negative adjustment of -100 posted!
  const saleItem = (await srv.request('GET', `/api/sales/${sale.id}`, { token: adminToken })).data.items[0];
  const retRes = await srv.request('POST', '/api/sales-returns', {
    token: adminToken,
    body: {
      sale_id: sale.id,
      sale_item_id: saleItem.id,
      qty: 1,
      return_type: 'usage',
      refund_method: 'refund',
      reason: 'Customer changed mind',
    },
  });
  assert.equal(retRes.status, 201);
  assert.equal(retRes.data.salesReturn.commission_clawback, 0);

  const rep2 = await srv.request('GET', '/api/employees/commission-report', { token: adminToken });
  const row2 = rep2.data.report.find((r) => r.employee_id === empId);
  assert.equal(row2.status, 'paid');
  assert.equal(row2.adjustments, -100);
  assert.equal(row2.net_payable, 100);

  // If the return itself is later deleted, the adjustment is reversed cleanly
  const delRet = await srv.request('DELETE', `/api/sales-returns/${retRes.data.salesReturn.id}`, {
    token: adminToken,
  });
  assert.equal(delRet.status, 200);
  const rep3 = await srv.request('GET', '/api/employees/commission-report', { token: adminToken });
  const row3 = rep3.data.report.find((r) => r.employee_id === empId);
  assert.equal(row3.adjustments, 0);
  assert.equal(row3.net_payable, 200);
});
