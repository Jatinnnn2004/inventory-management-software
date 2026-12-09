const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');
const { normalizePhone } = require('../src/utils/phone');
const { resolveGstRate, calculateGstBreakdown } = require('../src/utils/gst');

test('Phase 1: Schema, Seed, Auth, Forced Password Change, Roles & Utils', async (t) => {
  const srv = await startTestServer();
  t.after(async () => srv.close());

  const db = getDb();

  await t.test('Seed creates admin with must_change_password, settings, and 3 product types', () => {
    const types = db.prepare(`SELECT name, slug, has_manufacturer_barcode, has_variants, barcode_prefix FROM product_types ORDER BY sort_order`).all();
    assert.equal(types.length, 3);
    assert.equal(types[0].slug, 'cosmetics');
    assert.equal(types[0].has_manufacturer_barcode, 1);
    assert.equal(types[1].slug, 'jewellery');
    assert.equal(types[1].barcode_prefix, 'KJ');
    assert.equal(types[2].slug, 'undergarments');
    assert.equal(types[2].has_variants, 1);
    assert.equal(types[2].barcode_prefix, 'KU');

    const shopSetting = db.prepare(`SELECT value FROM settings WHERE key = 'shop_name'`).get();
    assert.equal(shopSetting.value, 'KRISHNA COLLECTION');
  });

  let adminToken = '';
  await t.test('Admin login & forced password change', async () => {
    const loginRes = await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'admin123' },
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.data.user.role, 'admin');
    assert.equal(loginRes.data.user.must_change_password, true);
    adminToken = loginRes.data.token;

    const cpRes = await srv.request('POST', '/api/auth/change-password', {
      token: adminToken,
      body: { currentPassword: 'admin123', newPassword: 'newAdminPassword1' },
    });
    assert.equal(cpRes.status, 200);

    const meRes = await srv.request('GET', '/api/auth/me', { token: adminToken });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.user.must_change_password, false);
  });

  await t.test('Admin can create staff user; staff is blocked from admin routes', async () => {
    const createStaff = await srv.request('POST', '/api/auth/users', {
      token: adminToken,
      body: { username: 'staff1', password: 'staffPassword1', full_name: 'Riya Staff', role: 'staff' },
    });
    assert.equal(createStaff.status, 201);
    assert.equal(createStaff.data.user.role, 'staff');

    const staffLogin = await srv.request('POST', '/api/auth/login', {
      body: { username: 'staff1', password: 'staffPassword1' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken = staffLogin.data.token;

    const staffListUsers = await srv.request('GET', '/api/auth/users', { token: staffToken });
    assert.equal(staffListUsers.status, 403);
  });

  await t.test('Phone normalization & GST breakdown utility', () => {
    assert.equal(normalizePhone('98765 43210'), '919876543210');
    assert.equal(normalizePhone('09876543210'), '919876543210');
    assert.equal(normalizePhone('+91 98765-43210'), '919876543210');

    const slabLow = resolveGstRate({
      gstEnabled: true,
      billType: 'gst',
      productType: { slab_enabled: 1, slab_threshold: 2500, slab_below_gst: 5, slab_above_gst: 18 },
      unitDiscountedPrice: 1500,
    });
    assert.equal(slabLow, 5);

    const slabHigh = resolveGstRate({
      gstEnabled: true,
      billType: 'gst',
      productType: { slab_enabled: 1, slab_threshold: 2500, slab_below_gst: 5, slab_above_gst: 18 },
      unitDiscountedPrice: 2600,
    });
    assert.equal(slabHigh, 18);

    const localGst = calculateGstBreakdown({ inclusiveAmount: 1050, gstRate: 5, billingState: 'local' });
    assert.equal(localGst.taxableValue, 1000);
    assert.equal(localGst.cgst, 25);
    assert.equal(localGst.sgst, 25);
    assert.equal(localGst.igst, 0);
  });
});
