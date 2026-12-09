const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');

test('Phase 2: Settings, Product Types, Cosmetics/Jewellery/Undergarments, Stock Movements & Label PDF', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  const adminToken = adminLogin.data.token;

  await srv.request('POST', '/api/auth/users', {
    token: adminToken,
    body: { username: 'posstaff', password: 'staffPassword1', full_name: 'POS Staff', role: 'staff' },
  });
  const staffLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'posstaff', password: 'staffPassword1' },
  });
  const staffToken = staffLogin.data.token;

  const typesRes = await srv.request('GET', '/api/settings/product-types', { token: adminToken });
  const types = typesRes.data.productTypes;
  const cosmetics = types.find((x) => x.slug === 'cosmetics');
  const jewellery = types.find((x) => x.slug === 'jewellery');
  const undergarments = types.find((x) => x.slug === 'undergarments');

  await t.test('Staff is blocked from /api/settings and /api/products delete, allowed on inventory with cost_price stripped', async () => {
    const staffSettings = await srv.request('GET', '/api/settings', { token: staffToken });
    assert.equal(staffSettings.status, 403);

    const staffProducts = await srv.request('GET', '/api/products', { token: staffToken });
    assert.equal(staffProducts.status, 200);

    await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { staff_can_view_inventory: 'false' } },
    });
    const blockedProducts = await srv.request('GET', '/api/products', { token: staffToken });
    assert.equal(blockedProducts.status, 403);
    await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { staff_can_view_inventory: 'true' } },
    });
  });

  await t.test('Cosmetics uses manufacturer barcode; Jewellery generates KJ barcode; Undergarments creates variants with KU barcodes', async () => {
    const cosRes = await srv.request('POST', '/api/products', {
      token: adminToken,
      body: {
        product_type_id: cosmetics.id,
        name: 'Lakme Matte Lipstick',
        brand: 'Lakme',
        category: 'Lipstick',
        barcode: '8901030123456',
        cost_price: 200,
        mrp: 350,
        selling_price: 320,
        stock_qty: 10,
      },
    });
    assert.equal(cosRes.status, 201);
    assert.equal(cosRes.data.product.variants[0].barcode, '8901030123456');

    // Staff lookup must NOT contain cost_price
    const lookupRes = await srv.request('GET', '/api/products/lookup?barcode=8901030123456', {
      token: staffToken,
    });
    assert.equal(lookupRes.status, 200);
    assert.equal('cost_price' in lookupRes.data.product, false);
    assert.equal('cost_price' in lookupRes.data.variant, false);

    // Jewellery generated barcode (numeric-only default for 35x15 Code128C)
    const jewRes = await srv.request('POST', '/api/products', {
      token: adminToken,
      body: {
        product_type_id: jewellery.id,
        name: 'Oxidised Jhumka',
        cost_price: 90,
        mrp: 299,
        selling_price: 249,
        stock_qty: 5,
      },
    });
    assert.equal(jewRes.status, 201);
    assert.match(jewRes.data.product.variants[0].barcode, /^\d{6,}$/);

    // Undergarments multi-variant
    const ugRes = await srv.request('POST', '/api/products', {
      token: adminToken,
      body: {
        product_type_id: undergarments.id,
        name: 'Comfort Cotton Bra',
        brand: 'Jockey',
        category: 'Bra',
        fabric: 'Cotton',
        cost_price: 300,
        mrp: 599,
        selling_price: 549,
        variants: [
          { size: '34B', colour: 'Black', stock_qty: 4 },
          { size: '34B', colour: 'Skin', stock_qty: 3 },
        ],
      },
    });
    assert.equal(ugRes.status, 201);
    assert.equal(ugRes.data.product.variants.length, 2);
    assert.match(ugRes.data.product.variants[0].barcode, /^\d{6,}$/);
    assert.match(ugRes.data.product.variants[1].barcode, /^\d{6,}$/);
    assert.notEqual(ugRes.data.product.variants[0].barcode, ugRes.data.product.variants[1].barcode);

    // Stock adjustment logs movement
    const adjRes = await srv.request(
      'POST',
      `/api/products/variants/${ugRes.data.product.variants[0].id}/stock-adjust`,
      {
        token: adminToken,
        body: { qty_change: 2, reason: 'Extra stock received' },
      }
    );
    assert.equal(adjRes.status, 200);
    assert.equal(adjRes.data.variant.stock_qty, 6);

    const db = getDb();
    const movs = db
      .prepare(`SELECT * FROM stock_movements WHERE variant_id = ?`)
      .all(ugRes.data.product.variants[0].id);
    assert.equal(movs.length, 2);

    // Generate 2-up barcode label PDF (odd total copies = 3 -> 2 pages, 2nd page right column blank)
    const pdfRes = await srv.request('POST', '/api/labels/pdf', {
      token: adminToken,
      body: {
        items: [
          { variant_id: ugRes.data.product.variants[0].id, copies: 2 },
          { variant_id: ugRes.data.product.variants[1].id, copies: 1 },
        ],
      },
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfRes.data.subarray(0, 4).toString(), '%PDF');
  });

  await t.test('Unique barcode per piece setting creates product_pieces rows', async () => {
    await srv.request('PUT', '/api/settings', {
      token: adminToken,
      body: { settings: { unique_barcode_per_piece: 'true' } },
    });

    const jew2 = await srv.request('POST', '/api/products', {
      token: adminToken,
      body: {
        product_type_id: jewellery.id,
        name: 'Pearl Necklace Set',
        cost_price: 250,
        mrp: 699,
        selling_price: 599,
        stock_qty: 3,
      },
    });
    assert.equal(jew2.status, 201);
    const db = getDb();
    const pieces = db
      .prepare(`SELECT * FROM product_pieces WHERE variant_id = ?`)
      .all(jew2.data.product.variants[0].id);
    assert.equal(pieces.length, 3);

    // Lookup by specific piece barcode returns piece object
    const pieceLookup = await srv.request(
      'GET',
      `/api/products/lookup?barcode=${encodeURIComponent(pieces[0].piece_barcode)}`,
      { token: staffToken }
    );
    assert.equal(pieceLookup.status, 200);
    assert.equal(pieceLookup.data.piece.piece_barcode, pieces[0].piece_barcode);
  });

  await t.test('Undergarments support mixed existing QR/barcode and auto-generated variants, plus duplicate 409 check', async () => {
    const typesRes = await srv.request('GET', '/api/settings/product-types', { token: adminToken });
    const ugType = typesRes.data.productTypes.find((x) => x.slug === 'undergarments');

    const res = await srv.request('POST', '/api/purchases/merged', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        lines: [
          {
            product_type_id: ugType.id,
            name: 'Enamor QR Bra',
            brand: 'Enamor',
            cost_price: 300,
            mrp: 699,
            selling_price: 599,
            variants: [
              { size: '34B', colour: 'Black', barcode: 'ENAMOR-QR-34B-BLK', stock_qty: 3 },
              { size: '36B', colour: 'Skin', stock_qty: 2 },
            ],
          },
        ],
      },
    });
    assert.equal(res.status, 201);
    const createdVars = res.data.products[0].variants;
    assert.equal(createdVars[0].barcode, 'ENAMOR-QR-34B-BLK');
    assert.ok(createdVars[1].barcode && createdVars[1].barcode !== 'ENAMOR-QR-34B-BLK');

    // Duplicate QR across variants or existing DB returns 409
    const dupRes = await srv.request('POST', '/api/purchases/merged', {
      token: adminToken,
      body: {
        bill_type: 'gst',
        lines: [
          {
            product_type_id: ugType.id,
            name: 'Duplicate QR Bra',
            cost_price: 300,
            mrp: 699,
            selling_price: 599,
            variants: [{ size: '34B', colour: 'Black', barcode: 'ENAMOR-QR-34B-BLK', stock_qty: 1 }],
          },
        ],
      },
    });
    assert.equal(dupRes.status, 409);

    // Edit variant barcode via PUT
    const updRes = await srv.request('PUT', `/api/products/${res.data.products[0].id}`, {
      token: adminToken,
      body: {
        variants: [{ id: createdVars[1].id, barcode: 'ENAMOR-QR-36B-SKN' }],
      },
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.data.product.variants[1].barcode, 'ENAMOR-QR-36B-SKN');
  });
});
