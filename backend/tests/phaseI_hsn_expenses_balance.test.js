const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');

test('Phase I: HSN Code in Stock Entry, Expenses Ledger & Balance Sheet Report', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  const adminToken = adminLogin.data.token;

  await srv.request('POST', '/api/auth/users', {
    token: adminToken,
    body: { username: 'staff_exp', full_name: 'Staff Exp', password: 'staffPassword123', role: 'staff' },
  });
  const staffLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'staff_exp', password: 'staffPassword123' },
  });
  const staffToken = staffLogin.data.token;

  await t.test('Stock entry & products save, update, and search HSN code', async () => {
    const types = (await srv.request('GET', '/api/settings/product-types', { token: adminToken })).data.productTypes;
    const cosType = types.find((x) => x.slug === 'cosmetics');

    const createRes = await srv.request('POST', '/api/purchases/merged', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        payment_status: 'paid',
        lines: [
          {
            product_type_id: cosType.id,
            name: 'Matte Foundation',
            brand: 'Lakme',
            hsn_code: '3304',
            barcode: '8901234000011',
            cost_price: 200,
            mrp: 500,
            selling_price: 420,
            stock_qty: 5,
          },
        ],
      },
    });
    assert.equal(createRes.status, 201);
    const prodId = createRes.data.products[0].id;
    assert.equal(createRes.data.products[0].hsn_code, '3304');

    const searchRes = await srv.request('GET', '/api/products?q=3304', { token: adminToken });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.products.length, 1);
    assert.equal(searchRes.data.products[0].hsn_code, '3304');

    const updRes = await srv.request('PUT', `/api/products/${prodId}`, {
      token: adminToken,
      body: { hsn_code: '330499' },
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.data.product.hsn_code, '330499');
  });

  await t.test('Expenses CRUD, trash/restore, and Balance Sheet / P&L integration', async () => {
    const staffDenied = await srv.request('GET', '/api/expenses', { token: staffToken });
    assert.equal(staffDenied.status, 403);

    const today = new Date().toISOString().slice(0, 10);
    const e1 = await srv.request('POST', '/api/expenses', {
      token: adminToken,
      body: {
        expense_date: today,
        category: 'Rent',
        title: 'December Shop Rent',
        amount: 1200,
        payment_mode: 'bank',
        paid_to: 'Landlord',
      },
    });
    assert.equal(e1.status, 201);

    const e2 = await srv.request('POST', '/api/expenses', {
      token: adminToken,
      body: {
        expense_date: today,
        category: 'Electricity & Internet',
        title: 'Power Bill',
        amount: 300,
        payment_mode: 'cash',
      },
    });
    assert.equal(e2.status, 201);

    const listRes = await srv.request('GET', '/api/expenses', { token: adminToken });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.data.summary.total_amount, 1500);
    assert.equal(listRes.data.summary.cash_total, 300);
    assert.equal(listRes.data.summary.non_cash_total, 1200);

    // Make a sale so Balance Sheet has both Income and Expenses
    const prod = (await srv.request('GET', '/api/products?q=8901234000011', { token: adminToken })).data.products[0];
    const saleRes = await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'estimate',
        items: [{ variant_id: prod.variants[0].id, qty: 2, selling_price: 420 }],
        split_cash: 840,
      },
    });
    assert.equal(saleRes.status, 201);

    const bsRes = await srv.request('GET', '/api/reports/balance-sheet', { token: adminToken });
    assert.equal(bsRes.status, 200);
    assert.equal(bsRes.data.summary.total_income, 840);
    assert.equal(bsRes.data.summary.shop_expenses, 1500);
    assert.ok(bsRes.data.rows.some((r) => r.section === 'INCOME' && r.particular.includes('Total Net Sales Income')));
    assert.ok(bsRes.data.rows.some((r) => r.section === 'EXPENSE' && r.particular.includes('Rent')));

    // Soft delete e2 -> shop expenses drop to 1200, then restore -> back to 1500
    const delRes = await srv.request('DELETE', `/api/expenses/${e2.data.expense.id}`, { token: adminToken });
    assert.equal(delRes.status, 200);
    const bsAfterDel = await srv.request('GET', '/api/reports/balance-sheet', { token: adminToken });
    assert.equal(bsAfterDel.data.summary.shop_expenses, 1200);

    const restRes = await srv.request('POST', `/api/expenses/${e2.data.expense.id}/restore`, { token: adminToken });
    assert.equal(restRes.status, 200);
    const bsAfterRest = await srv.request('GET', '/api/reports/balance-sheet', { token: adminToken });
    assert.equal(bsAfterRest.data.summary.shop_expenses, 1500);

    const pdfRes = await srv.request('GET', '/api/reports/balance-sheet?format=pdf', { token: adminToken });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.data.subarray(0, 4).toString(), '%PDF');
  });
});
