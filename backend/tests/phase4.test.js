const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { whatsappService } = require('../src/services/whatsappService');

test('Phase 4: WhatsApp Service, Background Queue, Sales History, Resend & Estimate-to-GST', async (t) => {
  const srv = await startTestServer();
  t.after(async () => {
    whatsappService.setTransport(null);
    await srv.close();
  });

  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  const adminToken = adminLogin.data.token;

  await srv.request('POST', '/api/auth/users', {
    token: adminToken,
    body: { username: 'wa_staff', password: 'staffPassword1', full_name: 'WA Staff', role: 'staff' },
  });
  const staffLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'wa_staff', password: 'staffPassword1' },
  });
  const staffToken = staffLogin.data.token;

  const typesRes = await srv.request('GET', '/api/settings/product-types', { token: adminToken });
  const jewType = typesRes.data.productTypes.find((x) => x.slug === 'jewellery');

  const prod = await srv.request('POST', '/api/products', {
    token: adminToken,
    body: {
      product_type_id: jewType.id,
      name: 'Kundan Bangle',
      bill_type: 'estimate',
      cost_price: 200,
      mrp: 500,
      selling_price: 450,
      stock_qty: 10,
    },
  });
  const variantId = prod.data.product.variants[0].id;

  await t.test('Staff can access WhatsApp status and test send', async () => {
    const sentMessages = [];
    whatsappService.setTransport(async (msg) => {
      sentMessages.push(msg);
      return { ok: true };
    });

    const st = await srv.request('GET', '/api/whatsapp/status', { token: staffToken });
    assert.equal(st.status, 200);

    const testSend = await srv.request('POST', '/api/whatsapp/test', {
      token: staffToken,
      body: { phone: '9811122233', message: 'Hello from POS' },
    });
    assert.equal(testSend.status, 200);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].phone, '919811122233');
  });

  await t.test('Sale triggers background WhatsApp delivery; failed bills can be retried; estimate converts to GST', async () => {
    // First simulate WhatsApp failure on sale creation
    whatsappService.setTransport(async () => {
      throw new Error('WhatsApp offline');
    });

    const estSale = await srv.request('POST', '/api/sales', {
      token: adminToken,
      body: {
        bill_type: 'estimate',
        customer_name: 'Priya',
        customer_phone: '9822233344',
        payment_mode: 'cash',
        items: [{ variant_id: variantId, qty: 1 }],
      },
    });
    assert.equal(estSale.status, 201);
    const saleId = estSale.data.sale.id;

    // Wait briefly for setImmediate queue to run
    await new Promise((r) => setTimeout(r, 150));

    const history1 = await srv.request('GET', '/api/sales?whatsapp_status=failed', {
      token: adminToken,
    });
    assert.equal(history1.status, 200);
    assert.ok(history1.data.sales.some((s) => s.id === saleId && s.whatsapp_status === 'failed'));

    // Now restore transport and retry all failed
    const delivered = [];
    whatsappService.setTransport(async (msg) => {
      delivered.push(msg);
      return { ok: true };
    });

    const retryRes = await srv.request('POST', '/api/sales/retry-failed-whatsapp', {
      token: adminToken,
    });
    assert.equal(retryRes.status, 200);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].filename, `${estSale.data.sale.invoice_no}.pdf`);
    assert.ok(Buffer.isBuffer(delivered[0].pdfBuffer));

    // Resend to a different phone number
    const resendOther = await srv.request('POST', `/api/sales/${saleId}/resend-whatsapp`, {
      token: adminToken,
      body: { phone: '9833344455' },
    });
    assert.equal(resendOther.status, 200);
    assert.equal(delivered[1].phone, '919833344455');

    // Convert Estimate to GST bill
    const convRes = await srv.request('POST', `/api/sales/${saleId}/convert-to-gst`, {
      token: adminToken,
    });
    assert.equal(convRes.status, 200);
    assert.equal(convRes.data.sale.bill_type, 'gst');
    assert.ok(convRes.data.sale.total_gst > 0);
  });
});
