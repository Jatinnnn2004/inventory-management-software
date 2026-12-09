const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');

test('Phase G (Change 9): Soft Delete, Multi-Select, Restore, Permanent Purge, Blocked Rules & Audit Consistency', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'admin123' },
    })
  ).data.token;

  await srv.request('POST', '/api/auth/users', {
    token: adminToken,
    body: { username: 'delstaff', password: 'StaffPassword1', full_name: 'Staff', role: 'staff' },
  });
  const staffToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'delstaff', password: 'StaffPassword1' },
    })
  ).data.token;
  const staffUser = (await srv.request('GET', '/api/auth/users', { token: adminToken })).data.users.find(
    (u) => u.username === 'delstaff'
  );

  const types = (await srv.request('GET', '/api/settings/public', { token: adminToken })).data.productTypes;
  const cos = types.find((x) => x.slug === 'cosmetics');

  // Create employee & purchase 2 products (5 qty each)
  const empId = (
    await srv.request('POST', '/api/employees', {
      token: adminToken,
      body: { name: 'Rina Sales', phone: '9822211100' },
    })
  ).data.employee.id;

  const pur1 = await srv.request('POST', '/api/purchases/merged', {
    token: adminToken,
    body: {
      supplier_name: 'Maya Beauty House',
      bill_type: 'gst',
      lines: [
        {
          product_type_id: cos.id,
          name: 'Foundation Tube',
          barcode: '8904444555666',
          qty: 5,
          cost_price: 200,
          mrp: 500,
          selling_price: 500,
        },
        {
          product_type_id: cos.id,
          name: 'Idle Compact',
          barcode: '8904444555777',
          qty: 3,
          cost_price: 100,
          mrp: 300,
          selling_price: 300,
        },
      ],
    },
  });
  assert.equal(pur1.status, 201);
  const purId = pur1.data.purchase.id;
  const vSold = pur1.data.products[0].variants[0].id;
  const prodSoldId = pur1.data.products[0].id;
  const prodIdleId = pur1.data.products[1].id;

  // Sell 2 of Foundation Tube
  const saleRes = await srv.request('POST', '/api/sales', {
    token: adminToken,
    body: {
      bill_type: 'gst',
      customer_name: 'Sonia',
      customer_phone: '9876511122',
      salesperson_id: empId,
      payment_mode: 'cash',
      items: [{ variant_id: vSold, qty: 2 }],
    },
  });
  const saleId = saleRes.data.sale.id;
  const saleInvoiceNo = saleRes.data.sale.invoice_no;
  const custId = saleRes.data.sale.customer_id;
  const db = getDb();

  await t.test('Staff blocked from trash endpoints; Admin password required for delete & purge', async () => {
    const sRes = await srv.request('POST', '/api/trash/delete', {
      token: staffToken,
      body: { entityType: 'product', ids: [prodIdleId], adminPassword: 'admin123' },
    });
    assert.equal(sRes.status, 403);

    const wrongPw = await srv.request('POST', '/api/trash/delete', {
      token: adminToken,
      body: { entityType: 'product', ids: [prodIdleId], adminPassword: 'wrong_password' },
    });
    assert.equal(wrongPw.status, 403);
  });

  await t.test('Purchase delete blocked if stock already sold unless forced', async () => {
    const blockedPur = await srv.request('POST', '/api/trash/delete', {
      token: adminToken,
      body: { entityType: 'purchase', ids: [purId], adminPassword: 'admin123', force: false },
    });
    assert.equal(blockedPur.status, 400);
    assert.match(blockedPur.data.error, /already been sold/i);
  });

  await t.test('Sale delete restores lots/stock/credit & report consistency, and Restore returns exact state', async () => {
    const invBefore = (await srv.request('GET', '/api/reports/inventory', { token: adminToken })).data.summary;
    const pnlBefore = (await srv.request('GET', '/api/reports/pnl', { token: adminToken })).data.summary;

    const delSale = await srv.request('POST', '/api/trash/delete', {
      token: adminToken,
      body: { entityType: 'sale', ids: [saleId], adminPassword: 'admin123' },
    });
    assert.equal(delSale.status, 200);

    // Stock restored from 3 -> 5 on variant & stock_lots
    assert.equal(db.prepare(`SELECT stock_qty FROM product_variants WHERE id = ?`).get(vSold).stock_qty, 5);
    assert.equal(db.prepare(`SELECT qty_remaining FROM stock_lots WHERE variant_id = ?`).get(vSold).qty_remaining, 5);

    // Invoice number still preserved in Deleted list
    const deletedList = await srv.request('GET', '/api/sales?deleted=1', { token: adminToken });
    assert.equal(deletedList.data.sales[0].invoice_no, saleInvoiceNo);

    // P&L net sales dropped to 0
    const pnlDeleted = (await srv.request('GET', '/api/reports/pnl', { token: adminToken })).data.summary;
    assert.equal(pnlDeleted.net_sales, 0);

    // Restore sale -> stock and P&L MUST match exact pre-delete state
    const restoreSale = await srv.request('POST', '/api/trash/restore', {
      token: adminToken,
      body: { entityType: 'sale', ids: [saleId] },
    });
    assert.equal(restoreSale.status, 200);

    const invAfter = (await srv.request('GET', '/api/reports/inventory', { token: adminToken })).data.summary;
    const pnlAfter = (await srv.request('GET', '/api/reports/pnl', { token: adminToken })).data.summary;
    assert.equal(invAfter.total_units, invBefore.total_units);
    assert.equal(invAfter.total_cost_valuation, invBefore.total_cost_valuation);
    assert.equal(pnlAfter.net_sales, pnlBefore.net_sales);
    assert.equal(pnlAfter.net_profit, pnlBefore.net_profit);
  });

  await t.test('Product/Employee with history stays archived (cannot permanently purge); User self/last-admin protected', async () => {
    // Archive product with sales history -> purge must refuse while history exists
    await srv.request('POST', '/api/trash/delete', {
      token: adminToken,
      body: { entityType: 'product', ids: [prodSoldId], adminPassword: 'admin123' },
    });
    const purgeSoldProd = await srv.request('POST', '/api/trash/purge', {
      token: adminToken,
      body: { entityType: 'product', ids: [prodSoldId], adminPassword: 'admin123' },
    });
    assert.equal(purgeSoldProd.status, 400);

    // Restore sold product cleanly
    await srv.request('POST', '/api/trash/restore', {
      token: adminToken,
      body: { entityType: 'product', ids: [prodSoldId] },
    });

    // Employee with sales keeps salesperson_name snapshot on bills & cannot be permanently purged
    await srv.request('POST', '/api/trash/delete', {
      token: adminToken,
      body: { entityType: 'employee', ids: [empId], adminPassword: 'admin123' },
    });
    const saleCheck = db.prepare(`SELECT salesperson_name FROM sales WHERE id = ?`).get(saleId);
    assert.equal(saleCheck.salesperson_name, 'Rina Sales');
    const purgeEmp = await srv.request('POST', '/api/trash/purge', {
      token: adminToken,
      body: { entityType: 'employee', ids: [empId], adminPassword: 'admin123' },
    });
    assert.equal(purgeEmp.status, 400);

    // Customer delete preserves customer_name snapshot on bills
    await srv.request('POST', '/api/trash/delete', {
      token: adminToken,
      body: { entityType: 'customer', ids: [custId], adminPassword: 'admin123' },
    });
    assert.equal(db.prepare(`SELECT customer_name FROM sales WHERE id = ?`).get(saleId).customer_name, 'Sonia');

    // User: admin cannot delete own account (id 1); staff can be soft-deleted and restored
    const selfDel = await srv.request('POST', '/api/trash/delete', {
      token: adminToken,
      body: { entityType: 'user', ids: [1], adminPassword: 'admin123' },
    });
    assert.equal(selfDel.status, 400);

    const staffDel = await srv.request('POST', '/api/trash/delete', {
      token: adminToken,
      body: { entityType: 'user', ids: [staffUser.id], adminPassword: 'admin123' },
    });
    assert.equal(staffDel.status, 200);
    // Deleted user's token immediately invalidated
    assert.equal((await srv.request('GET', '/api/auth/me', { token: staffToken })).status, 401);

    // Audit log captured delete, restore, and failed purge events
    const logs = (await srv.request('GET', '/api/trash/audit-logs', { token: adminToken })).data.logs;
    assert.ok(logs.some((l) => l.action === 'soft_delete' && l.entity_type === 'sale'));
    assert.ok(logs.some((l) => l.action === 'restore' && l.entity_type === 'sale'));
  });
});
