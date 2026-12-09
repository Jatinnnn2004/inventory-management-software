const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { startTestServer } = require('./testHelper');
const { getDb } = require('../src/db/connection');
const { whatsappService } = require('../src/services/whatsappService');

test('Phase C: Forgot password (WhatsApp OTP, rate/attempt limits, recovery code, CLI) & Staff inventory permissions', async (t) => {
  const sentMessages = [];
  whatsappService.setTransport(async ({ phone, text, caption }) => {
    sentMessages.push({ phone, text: text || caption || '' });
  });
  whatsappService.status = 'connected';
  t.after(() => {
    whatsappService.setTransport(null);
    whatsappService.status = 'disconnected';
  });

  const srv = await startTestServer();
  t.after(async () => srv.close());

  const db = getDb();

  // Admin login + change password (must require >= 8 chars)
  const adminLogin = await srv.request('POST', '/api/auth/login', {
    body: { username: 'admin', password: 'admin123' },
  });
  let adminToken = adminLogin.data.token;

  const shortPw = await srv.request('POST', '/api/auth/change-password', {
    token: adminToken,
    body: { currentPassword: 'admin123', newPassword: 'short' },
  });
  assert.equal(shortPw.status, 400);

  await srv.request('POST', '/api/auth/change-password', {
    token: adminToken,
    body: { currentPassword: 'admin123', newPassword: 'AdminStrongPass1' },
  });

  adminToken = (
    await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'AdminStrongPass1' },
    })
  ).data.token;

  // Set admin mobile for WhatsApp OTP
  await srv.request('PUT', '/api/settings', {
    token: adminToken,
    body: { settings: { admin_phone: '9876543210' } },
  });

  await t.test('WhatsApp OTP flow, expiry, attempt lock, and generic response', async () => {
    const ghostReq = await srv.request('POST', '/api/auth/forgot/request-otp', {
      body: { username: 'nonexistent_user_123' },
    });
    const realReq = await srv.request('POST', '/api/auth/forgot/request-otp', {
      body: { username: 'admin' },
    });
    assert.equal(ghostReq.status, 200);
    assert.equal(realReq.status, 200);
    assert.equal(ghostReq.data.message, realReq.data.message);

    assert.equal(sentMessages.length, 1);
    const otpMatch = sentMessages[0].text.match(/(\d{6})/);
    assert.ok(otpMatch, 'OTP must be 6 digits in WhatsApp message');
    const otp = otpMatch[1];

    // Wrong OTP attempt
    const wrongOtp = await srv.request('POST', '/api/auth/forgot/verify-otp', {
      body: { username: 'admin', otp: '000000', newPassword: 'NewOtpPassword1' },
    });
    assert.equal(wrongOtp.status, 400);

    // Correct OTP resets password and invalidates previous adminToken
    const resetOk = await srv.request('POST', '/api/auth/forgot/verify-otp', {
      body: { username: 'admin', otp, newPassword: 'NewOtpPassword1' },
    });
    assert.equal(resetOk.status, 200);
    assert.equal((await srv.request('GET', '/api/auth/me', { token: adminToken })).status, 401);

    adminToken = (
      await srv.request('POST', '/api/auth/login', {
        body: { username: 'admin', password: 'NewOtpPassword1' },
      })
    ).data.token;
    assert.ok(adminToken);

    // Rate limit max 3 OTP sends per hour per username+IP (realReq=1, second=2, third=3 -> 200; fourth=429)
    assert.equal((await srv.request('POST', '/api/auth/forgot/request-otp', { body: { username: 'admin' } })).status, 200);
    assert.equal((await srv.request('POST', '/api/auth/forgot/request-otp', { body: { username: 'admin' } })).status, 200);
    const countBefore4th = sentMessages.length;
    const fourthReq = await srv.request('POST', '/api/auth/forgot/request-otp', { body: { username: 'admin' } });
    assert.equal(fourthReq.status, 429);
    assert.equal(sentMessages.length, countBefore4th, '4th OTP within 1h should not send');

    // Force latest OTP expiry and verify rejection
    db.prepare(`UPDATE password_reset_otps SET expires_at = datetime('now', 'localtime', '-1 minute')`).run();
    const expiredRes = await srv.request('POST', '/api/auth/forgot/verify-otp', {
      body: { username: 'admin', otp: '123456', newPassword: 'NewOtpPassword2' },
    });
    assert.equal(expiredRes.status, 400);

    // Seed an active OTP row & test 5 failed attempts locking recovery for 15 minutes
    const adminRow = db.prepare(`SELECT id FROM users WHERE username = 'admin'`).get();
    db.prepare(`DELETE FROM password_reset_otps`).run();
    const validFuture = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    db.prepare(`INSERT INTO password_reset_otps (user_id, otp_hash, expires_at) VALUES (?, ?, ?)`).run(
      adminRow.id,
      '$2b$10$invalidhashpaddingpaddingpaddingpaddingpaddingpadding',
      validFuture
    );
    for (let i = 0; i < 4; i += 1) {
      const r = await srv.request('POST', '/api/auth/forgot/verify-otp', {
        body: { username: 'admin', otp: '000000', newPassword: 'AttemptPassword1' },
      });
      assert.equal(r.status, 400);
    }
    const lockTrigger = await srv.request('POST', '/api/auth/forgot/verify-otp', {
      body: { username: 'admin', otp: '000000', newPassword: 'AttemptPassword1' },
    });
    assert.equal(lockTrigger.status, 429);
    db.prepare(`DELETE FROM password_reset_otps`).run();
  });

  await t.test('One-time recovery code generation, single-use, auto-reissue & token invalidation', async () => {
    const genRes = await srv.request('POST', '/api/auth/recovery-code/generate', {
      token: adminToken,
      body: { currentPassword: 'NewOtpPassword1' },
    });
    assert.equal(genRes.status, 200);
    const code1 = genRes.data.recoveryCode;
    assert.ok(code1 && code1.includes('-'));

    const useRes = await srv.request('POST', '/api/auth/forgot/use-recovery-code', {
      body: { username: 'admin', recoveryCode: code1, newPassword: 'RecoveredPass2' },
    });
    assert.equal(useRes.status, 200);
    assert.ok(useRes.data.newRecoveryCode && useRes.data.newRecoveryCode !== code1);

    // Reusing old code must fail
    const reuseRes = await srv.request('POST', '/api/auth/forgot/use-recovery-code', {
      body: { username: 'admin', recoveryCode: code1, newPassword: 'RecoveredPass3' },
    });
    assert.equal(reuseRes.status, 400);

    // Old adminToken invalidated
    assert.equal((await srv.request('GET', '/api/auth/me', { token: adminToken })).status, 401);
    adminToken = (
      await srv.request('POST', '/api/auth/login', {
        body: { username: 'admin', password: 'RecoveredPass2' },
      })
    ).data.token;
  });

  await t.test('Admin reset-password for staff & CLI reset-admin script', async () => {
    const staffCreate = await srv.request('POST', '/api/auth/users', {
      token: adminToken,
      body: { username: 'cashier1', password: 'StaffPassword1', full_name: 'Cashier', role: 'staff' },
    });
    assert.equal(staffCreate.status, 201);
    const staffId = staffCreate.data.user.id;

    const resetStaff = await srv.request('POST', `/api/auth/users/${staffId}/reset-password`, {
      token: adminToken,
    });
    assert.equal(resetStaff.status, 200);
    assert.ok(resetStaff.data.tempPassword.length >= 8);

    const staffLogin = await srv.request('POST', '/api/auth/login', {
      body: { username: 'cashier1', password: resetStaff.data.tempPassword },
    });
    assert.equal(staffLogin.status, 200);
    assert.equal(staffLogin.data.user.must_change_password, true);

    // Test CLI script against this test DB
    execFileSync(
      'node',
      [path.join(__dirname, '..', 'scripts', 'reset-admin.js'), '--user', 'admin', '--password', 'CliResetPass9'],
      { env: { ...process.env, DB_PATH: srv.dbPath } }
    );
    const cliLogin = await srv.request('POST', '/api/auth/login', {
      body: { username: 'admin', password: 'CliResetPass9' },
    });
    assert.equal(cliLogin.status, 200);
    adminToken = cliLogin.data.token;
  });

  await t.test('Staff Inventory: write-only cost_price on add, never returned in GET/lookup/PUT, cannot delete', async () => {
    const cashierId = db.prepare(`SELECT id FROM users WHERE username = 'cashier1'`).get().id;
    const resetRes = await srv.request('POST', `/api/auth/users/${cashierId}/reset-password`, {
      token: adminToken,
    });
    const sToken = (
      await srv.request('POST', '/api/auth/login', {
        body: { username: 'cashier1', password: resetRes.data.tempPassword },
      })
    ).data.token;

    const types = (await srv.request('GET', '/api/settings/public', { token: sToken })).data.productTypes;
    const cos = types.find((x) => x.slug === 'cosmetics');

    // Staff adds product with write-only cost_price = 123
    const createRes = await srv.request('POST', '/api/products', {
      token: sToken,
      body: {
        product_type_id: cos.id,
        name: 'Staff Added Cream',
        barcode: '8909876543210',
        cost_price: 123,
        mrp: 299,
        selling_price: 250,
        stock_qty: 10,
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.data.product.cost_price, undefined);
    assert.equal(createRes.data.product.variants[0].cost_price, undefined);

    // Stored in DB for admin/profit
    const prodId = createRes.data.product.id;
    assert.equal(db.prepare(`SELECT cost_price FROM products WHERE id = ?`).get(prodId).cost_price, 123);

    // GET /api/products & /lookup strip cost_price for staff
    const staffList = await srv.request('GET', '/api/products', { token: sToken });
    assert.equal(staffList.status, 200);
    assert.equal(staffList.data.products[0].cost_price, undefined);
    assert.equal(staffList.data.products[0].variants[0].cost_price, undefined);

    const staffLookup = await srv.request('GET', '/api/products/lookup?barcode=8909876543210', { token: sToken });
    assert.equal(staffLookup.status, 200);
    assert.equal(staffLookup.data.product.cost_price, undefined);
    assert.equal(staffLookup.data.variant.cost_price, undefined);

    // Staff PUT cannot overwrite cost_price
    await srv.request('PUT', `/api/products/${prodId}`, {
      token: sToken,
      body: { name: 'Staff Renamed Cream', cost_price: 999 },
    });
    assert.equal(db.prepare(`SELECT cost_price FROM products WHERE id = ?`).get(prodId).cost_price, 123);

    // Staff DELETE -> 403
    const staffDel = await srv.request('DELETE', `/api/products/${prodId}`, { token: sToken });
    assert.equal(staffDel.status, 403);

    // Audit log recorded OTP, recovery code, and reset actions
    const auditCount = db.prepare(`SELECT COUNT(*) AS c FROM audit_logs`).get().c;
    assert.ok(auditCount >= 3);
  });
});
