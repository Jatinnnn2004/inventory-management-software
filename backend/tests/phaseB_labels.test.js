const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { checkLabelBarcodeFit, resolveLabelGeometry, MM_TO_PT } = require('../src/utils/barcode');

test('Phase B (Change 1): 35x15mm 2-up Labels, Scannability Check, Numeric Default & Calibration Sheet', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  const adminToken = adminLogin.data.token;

  await t.test('Default geometry is 35x15mm 2-up (roll width 75mm, page height 18mm)', async () => {
    const pub = await srv.request('GET', '/api/settings/public', { token: adminToken });
    assert.equal(pub.data.settings.label_width_mm, 35);
    assert.equal(pub.data.settings.label_height_mm, 15);
    assert.equal(pub.data.settings.label_columns, 2);
    assert.equal(pub.data.settings.label_paper_width_mm, 75);
    assert.equal(pub.data.settings.generated_barcode_format, 'numeric');

    const geom = resolveLabelGeometry(pub.data.settings);
    assert.equal(geom.rollWidthMm, 75);
    assert.equal(geom.dpi, 203);
  });

  await t.test('Numeric 6-digit barcode fits 35x15mm at >= 0.25mm/module; long alphanumeric code triggers warning', async () => {
    const shortFit = checkLabelBarcodeFit('100001', { label_width_mm: 35, label_height_mm: 15, label_dpi: 203 });
    assert.equal(shortFit.fits, true);
    assert.ok(shortFit.moduleWidthMm >= 0.25);
    assert.ok(shortFit.quietZoneMm >= 1.5);

    const longFit = checkLabelBarcodeFit('VERY-LONG-ALPHA-BARCODE-12345', { label_width_mm: 35, label_height_mm: 15, label_dpi: 203 });
    assert.equal(longFit.fits, false);
    assert.match(longFit.warning, /too long/i);

    const valRes = await srv.request('POST', '/api/labels/validate', {
      token: adminToken,
      body: { items: [{ barcode: '100001', name: 'Ring' }, { barcode: 'LONG-ALPHA-1234567890', name: 'Long' }] },
    });
    assert.equal(valRes.status, 200);
    assert.equal(valRes.data.warnings.length, 1);
  });

  await t.test('Generates 35x15mm 2-up odd-count label PDF and calibration sheet with exact MediaBox pt', async () => {
    const types = (await srv.request('GET', '/api/settings/product-types', { token: adminToken })).data.productTypes;
    const ugType = types.find((x) => x.slug === 'undergarments');
    const prod = (await srv.request('POST', '/api/products', {
      token: adminToken,
      body: {
        product_type_id: ugType.id,
        name: 'Cotton Bra',
        cost_price: 200,
        mrp: 499,
        selling_price: 450,
        variants: [{ size: '34B', colour: 'Black', stock_qty: 3 }],
      },
    })).data.product;
    const v = prod.variants[0];
    assert.match(v.barcode, /^\d{6,}$/);

    // 3 labels -> 2 pages (2nd page has odd right slot blank)
    const pdfRes = await srv.request('POST', '/api/labels/pdf', {
      token: adminToken,
      body: { items: [{ variant_id: v.id, copies: 3 }] },
    });
    assert.equal(pdfRes.status, 200);
    const pdfStr = pdfRes.data.toString('latin1');
    const expectedW = (75 * MM_TO_PT).toFixed(2); // 212.63
    const expectedH = (18 * MM_TO_PT).toFixed(2); // 51.03
    assert.ok(pdfStr.includes('/Count 2'), 'Expected 2 pages for 3 labels in 2-up layout');
    assert.ok(pdfStr.includes(`0 0 ${Number(75 * MM_TO_PT).toFixed(3).replace(/0+$/, '')}`) || pdfStr.includes('212.625'), `Expected width ~${expectedW}pt`);
    assert.ok(pdfStr.includes('51.03'), `Expected height ~${expectedH}pt`);

    const calRes = await srv.request('POST', '/api/labels/calibration-pdf', { token: adminToken });
    assert.equal(calRes.status, 200);
    assert.equal(calRes.data.subarray(0, 4).toString(), '%PDF');
  });

  await t.test('Prefixed barcode format toggle still produces KJ prefix when enabled', async () => {
    await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { generated_barcode_format: 'prefixed' } },
    });
    const types = (await srv.request('GET', '/api/settings/product-types', { token: adminToken })).data.productTypes;
    const jewType = types.find((x) => x.slug === 'jewellery');
    const prod = (await srv.request('POST', '/api/products', {
      token: adminToken,
      body: { product_type_id: jewType.id, name: 'Prefixed Bangle', cost_price: 50, mrp: 150, selling_price: 120, stock_qty: 2 },
    })).data.product;
    assert.match(prod.variants[0].barcode, /^KJ\d{6}$/);
  });
});
