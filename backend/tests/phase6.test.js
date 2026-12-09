const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');

test('Phase 6: Dashboard, Reports (GST/P&L/Size/DayEnd + Excel/CSV/PDF), Bulk Import & DB Backup/Restore', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  const adminToken = adminLogin.data.token;

  const typesRes = await srv.request('GET', '/api/settings/product-types', { token: adminToken });
  const ugType = typesRes.data.productTypes.find((x) => x.slug === 'undergarments');

  await t.test('Undergarments Excel template, preview, and grouped variant bulk import', async () => {
    const tplRes = await srv.request(
      'GET',
      `/api/import-export/template?type_id=${ugType.id}&format=xlsx`,
      { token: adminToken }
    );
    assert.equal(tplRes.status, 200);

    // Build an xlsx upload buffer with 2 variants of the same undergarment product
    const rows = [
      {
        product_name: 'Daily Cotton Panty',
        brand: 'Jockey',
        category: 'Panty',
        fabric: 'Cotton',
        size: 'M',
        colour: 'Black',
        barcode: '',
        cost: 120,
        mrp: 250,
        selling_price: 210,
        stock: 6,
      },
      {
        product_name: 'Daily Cotton Panty',
        brand: 'Jockey',
        category: 'Panty',
        fabric: 'Cotton',
        size: 'L',
        colour: 'Skin',
        barcode: '',
        cost: 120,
        mrp: 250,
        selling_price: 210,
        stock: 4,
      },
    ];
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const form = new FormData();
    form.append('file', new Blob([xlsxBuf]), 'undergarments.xlsx');
    form.append('type_id', String(ugType.id));
    form.append('auto_generate_barcodes', 'true');

    const prevFetch = await fetch(`${srv.baseUrl}/api/import-export/products/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    const prevJson = await prevFetch.json();
    assert.equal(prevFetch.status, 200);
    assert.equal(prevJson.valid_rows, 2);
    assert.equal(prevJson.error_count, 0);

    const form2 = new FormData();
    form2.append('file', new Blob([xlsxBuf]), 'undergarments.xlsx');
    form2.append('type_id', String(ugType.id));
    form2.append('duplicate_mode', 'skip');
    form2.append('auto_generate_barcodes', 'true');

    const commitFetch = await fetch(`${srv.baseUrl}/api/import-export/products/commit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form2,
    });
    const commitJson = await commitFetch.json();
    assert.equal(commitFetch.status, 201);
    assert.equal(commitJson.summary.createdProducts, 1); // Grouped into 1 product!
    assert.equal(commitJson.summary.createdVariants, 2);
  });

  await t.test('Dashboard & Reports (GST subtracts returns, P&L, Size Sales, Excel/CSV/PDF export)', async () => {
    const db = getDb();
    const variants = db.prepare(`SELECT * FROM product_variants ORDER BY id ASC`).all();

    // Sell 2 of M Black (420 -> 20 GST @ 5%)
    const saleRes = await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        billing_state: 'local',
        customer_phone: '9855544433',
        payment_mode: 'cash',
        items: [{ variant_id: variants[0].id, qty: 2 }],
      },
    });
    const sale = saleRes.data.sale;
    const saleDetail = await srv.request('GET', `/api/sales/${sale.id}`, { token: adminToken });

    // Return 1 qty (usage exchange) -> reverses half GST (10)
    await srv.request('POST', '/api/sales-returns', {
      token: adminToken,
      body: {
        sale_id: sale.id,
        sale_item_id: saleDetail.data.items[0].id,
        qty: 1,
        return_type: 'usage',
        refund_method: 'exchange',
        customer_phone: '9855544433',
      },
    });

    const dashRes = await srv.request('GET', '/api/reports/dashboard', { token: adminToken });
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.kpis.net_sales, 210);

    const gstRes = await srv.request('GET', '/api/reports/gst', { token: adminToken });
    assert.equal(gstRes.status, 200);
    assert.equal(gstRes.data.summary.net_taxable, 200);
    assert.equal(gstRes.data.summary.net_gst, 10);

    const sizeSales = await srv.request('GET', '/api/reports/size-sales', { token: adminToken });
    assert.equal(sizeSales.status, 200);
    assert.equal(sizeSales.data.rows[0].size, 'M');

    const pnlRes = await srv.request('GET', '/api/reports/pnl', { token: adminToken });
    assert.equal(pnlRes.status, 200);
    assert.equal(pnlRes.data.summary.net_profit, 80); // 200 rev - 120 cogs

    // Export CSV and PDF
    const csvRes = await srv.request('GET', '/api/reports/sales?format=csv', { token: adminToken });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.data.toString(), /invoice_no/);

    const pdfRes = await srv.request('GET', '/api/reports/gst?format=pdf', { token: adminToken });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.data.subarray(0, 4).toString(), '%PDF');
  });

  await t.test('Database Backup download & Restore', async () => {
    const backupRes = await srv.request('GET', '/api/import-export/backup', { token: adminToken });
    assert.equal(backupRes.status, 200);
    assert.equal(backupRes.data.subarray(0, 15).toString(), 'SQLite format 3');

    const form = new FormData();
    form.append('backup', new Blob([backupRes.data]), 'backup.db');
    const restoreFetch = await fetch(`${srv.baseUrl}/api/import-export/restore`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: form,
    });
    assert.equal(restoreFetch.status, 200);
  });
});
