const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');
const { generateInvoicePDFBuffer } = require('../src/utils/invoicePdf');

test('Phase 3: POS Sales (GST/Estimate), Discounts, Stock & 80mm Invoice PDF', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  const adminToken = adminLogin.data.token;

  const typesRes = await srv.request('GET', '/api/settings/product-types', { token: adminToken });
  const ugType = typesRes.data.productTypes.find((x) => x.slug === 'undergarments');
  const cosType = typesRes.data.productTypes.find((x) => x.slug === 'cosmetics');

  // Create products: 1 undergarment (<=2500 -> 5% slab) and 1 undergarment (>2500 -> 18% slab)
  const prodLow = await srv.request('POST', '/api/products', {
    token: adminToken,
    body: {
      product_type_id: ugType.id,
      name: 'Everyday Cotton Bra',
      cost_price: 500,
      mrp: 1200,
      selling_price: 1050,
      variants: [{ size: '34B', colour: 'Black', stock_qty: 10 }],
    },
  });
  const varLow = prodLow.data.product.variants[0];

  const prodHigh = await srv.request('POST', '/api/products', {
    token: adminToken,
    body: {
      product_type_id: ugType.id,
      name: 'Bridal Lingerie Set',
      cost_price: 1500,
      mrp: 3200,
      selling_price: 2950,
      variants: [{ size: '36C', colour: 'Red', stock_qty: 5 }],
    },
  });
  const varHigh = prodHigh.data.product.variants[0];

  const prodCos = await srv.request('POST', '/api/products', {
    token: adminToken,
    body: {
      product_type_id: cosType.id,
      name: 'Maybelline Foundation',
      barcode: '8901526100001',
      cost_price: 400,
      mrp: 650,
      selling_price: 590,
      stock_qty: 8,
    },
  });
  const varCos = prodCos.data.product.variants[0];

  await t.test('GST Bill calculates slab GST per line, deducts stock, generates 80mm PDF', async () => {
    const saleRes = await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        billing_state: 'local',
        customer_name: 'Ananya Sharma',
        customer_phone: '9876543210',
        payment_mode: 'upi',
        items: [
          { variant_id: varLow.id, qty: 1, discount_type: 'none', discount_value: 0 }, // 1050 @ 5% -> 50 GST
          { variant_id: varHigh.id, qty: 1, discount_type: 'none', discount_value: 0 }, // 2950 @ 18% -> 450 GST
        ],
      },
    });
    assert.equal(saleRes.status, 201);
    const sale = saleRes.data.sale;
    assert.match(sale.invoice_no, /^INV-\d{8}-\d{4}$/);
    assert.equal(sale.grand_total, 4000);
    assert.equal(sale.total_gst, 500);
    assert.equal(sale.cgst_amount, 250);
    assert.equal(sale.sgst_amount, 250);
    assert.equal(sale.igst_amount, 0);

    const db = getDb();
    const v1 = db.prepare(`SELECT stock_qty FROM product_variants WHERE id = ?`).get(varLow.id);
    assert.equal(v1.stock_qty, 9);

    // 80mm invoice PDF endpoint + buffer helper
    const pdfRes = await srv.request('GET', `/api/sales/${sale.id}/invoice-pdf`, {
      token: adminToken,
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfRes.data.subarray(0, 4).toString(), '%PDF');

    const buf = await generateInvoicePDFBuffer(sale.id);
    assert.ok(buf.length > 500);
  });

  await t.test('Estimated Bill has zero GST and split payment', async () => {
    await srv.request('POST', `/api/products/variants/${varCos.id}/stock-adjust`, {
      token: adminToken,
      body: { qty_change: 2, reason: 'Estimated lot restock', bill_type: 'estimate' },
    });
    const estRes = await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'estimate',
        customer_phone: '9876543210',
        bill_discount_type: 'fixed',
        bill_discount_value: 40,
        payment_mode: 'split',
        split_cash: 300,
        split_upi: 250,
        split_card: 0,
        items: [{ variant_id: varCos.id, qty: 1, lot_bill_type: 'estimate' }],
      },
    });
    assert.equal(estRes.status, 201);
    const sale = estRes.data.sale;
    assert.equal(sale.bill_type, 'estimate');
    assert.equal(sale.total_gst, 0);
    assert.equal(sale.grand_total, 550); // 590 - 40
    assert.equal(sale.net_paid, 550);
  });
});
