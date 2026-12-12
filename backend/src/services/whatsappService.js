const path = require('path');
const fs = require('fs');
const { execSync, execFileSync } = require('child_process');
const QRCode = require('qrcode');
const { getDb } = require('../db/connection');
const { normalizePhone } = require('../utils/phone');
const { generateInvoicePDFBuffer, generateReturnSlipPDFBuffer } = require('../utils/invoicePdf');
const { getSettingsMap } = require('../routes/settings');
const { getWhatsappAuthDir } = require('../utils/appPaths');

function getAuthDir() {
  return getWhatsappAuthDir();
}

function resolveBrowserExecutablePath() {
  const envPath = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates = [];
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    );
    if (localApp) {
      candidates.push(path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return undefined;
}

/**
 * WhatsAppService abstracts messaging behind a clean interface so the unofficial
 * `whatsapp-web.js` (LocalAuth) transport can be swapped for the official
 * WhatsApp Cloud API later without changing POS, Sales, or Returns code.
 */
class WhatsAppService {
  constructor() {
    this.client = null;
    this.status = 'disconnected'; // disconnected | connecting | qr_ready | connected
    this.qrDataUrl = null;
    this.lastError = '';
    this.connectedInfo = null;
    this.queue = [];
    this.processing = false;
    this.customTransport = null; // used in tests or Cloud API adapter
    this._readyWaiters = [];
  }

  setTransport(fn) {
    this.customTransport = fn;
  }

  getStatus() {
    return {
      status: this.status,
      qrDataUrl: this.qrDataUrl,
      lastError: this.lastError,
      connectedInfo: this.connectedInfo,
      queueLength: this.queue.length,
    };
  }

  hasSavedSession() {
    return fs.existsSync(path.join(getAuthDir(), 'session'));
  }

  /**
   * Terminate any orphaned Puppeteer Chromium process holding wwebjs_auth/session
   * and remove stale Chromium Singleton lock files without touching the saved session.
   */
  cleanupStaleBrowserLocks() {
    const authDir = getAuthDir();
    const sessionDir = path.join(authDir, 'session');
    try {
      if (process.platform === 'win32') {
        const psScript =
          "$dir = $env:KC_WA_SESSION_DIR; " +
          'if ($dir) { ' +
          'Get-CimInstance Win32_Process -Filter "Name = \'chrome.exe\' OR Name = \'msedge.exe\'" | ' +
          'Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($dir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | ' +
          'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } ' +
          '}';
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
          env: { ...process.env, KC_WA_SESSION_DIR: sessionDir },
          stdio: 'ignore',
          timeout: 5000,
        });
      } else {
        // Only target Chromium processes launched specifically for this app's wwebjs_auth directory
        execSync(`pkill -f "${authDir}" || true`, { stdio: 'ignore' });
      }
    } catch {
      // ignore if process lookup fails or no matching processes exist
    }
    for (const lockName of [
      'lockfile',
      'SingletonLock',
      'SingletonCookie',
      'SingletonSocket',
      'DevToolsActivePort',
    ]) {
      const p = path.join(sessionDir, lockName);
      try {
        if (fs.existsSync(p) || fs.lstatSync(p)) {
          fs.unlinkSync(p);
        }
      } catch {
        // ignore if absent
      }
    }
  }

  _resolveReadyWaiters(ok, err = null) {
    const waiters = this._readyWaiters.splice(0);
    for (const w of waiters) {
      w(ok, err);
    }
  }

  waitForReady(timeoutMs = 20000) {
    if (this.status === 'connected' && this.client) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this._readyWaiters = this._readyWaiters.filter((x) => x !== onDone);
        resolve(false);
      }, timeoutMs);
      const onDone = (ok) => {
        clearTimeout(timer);
        resolve(ok);
      };
      this._readyWaiters.push(onDone);
    });
  }

  async destroyKeepSession() {
    if (this.client) {
      try {
        await this.client.destroy();
      } catch {
        // ignore destroy error
      }
      this.client = null;
    }
    this.cleanupStaleBrowserLocks();
    this.status = 'disconnected';
    this.qrDataUrl = null;
    this.connectedInfo = null;
    this._resolveReadyWaiters(false);
    return this.getStatus();
  }

  async init() {
    if (this.client || this.status === 'connecting' || this.status === 'connected') {
      return this.getStatus();
    }
    this.status = 'connecting';
    this.lastError = '';

    // Clean any orphaned Chromium process/lock from a previous crash or restart
    this.cleanupStaleBrowserLocks();

    try {
      const { Client, LocalAuth } = require('whatsapp-web.js');
      const authDir = getAuthDir();
      fs.mkdirSync(authDir, { recursive: true });

      const executablePath = resolveBrowserExecutablePath();
      const puppeteerOpts = {
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-gpu',
        ],
      };
      if (executablePath) {
        puppeteerOpts.executablePath = executablePath;
      }

      const client = new Client({
        authStrategy: new LocalAuth({ dataPath: authDir }),
        puppeteer: puppeteerOpts,
      });

      client.on('qr', async (qr) => {
        try {
          this.qrDataUrl = await QRCode.toDataURL(qr);
          this.status = 'qr_ready';
          this._resolveReadyWaiters(false);
        } catch (err) {
          this.lastError = err.message;
        }
      });

      client.on('ready', () => {
        this.status = 'connected';
        this.qrDataUrl = null;
        this.lastError = '';
        this.connectedInfo = client.info
          ? { pushname: client.info.pushname, wid: client.info.wid?.user }
          : { connected: true };

        // Detect unexpected Chromium browser disconnect so status stays accurate
        if (client.pupBrowser && typeof client.pupBrowser.once === 'function') {
          client.pupBrowser.once('disconnected', () => {
            if (this.client === client) {
              this.status = 'disconnected';
              this.connectedInfo = null;
              this.client = null;
              this.lastError = 'WhatsApp browser closed unexpectedly. Click Reconnect.';
              this._resolveReadyWaiters(false);
            }
          });
        }

        this._resolveReadyWaiters(true);
        this.processQueue();
      });

      client.on('authenticated', () => {
        this.lastError = '';
      });

      client.on('auth_failure', (msg) => {
        this.status = 'disconnected';
        this.lastError = `Auth failure: ${msg}`;
        this.qrDataUrl = null;
        this._resolveReadyWaiters(false);
      });

      client.on('disconnected', (reason) => {
        this.status = 'disconnected';
        this.connectedInfo = null;
        this.lastError = reason ? String(reason) : 'Disconnected';
        this.client = null;
        this._resolveReadyWaiters(false);
      });

      this.client = client;
      client.initialize().catch((err) => {
        this.status = 'disconnected';
        this.lastError = err.message || 'Failed to launch WhatsApp Web client';
        this.client = null;
        this._resolveReadyWaiters(false);
      });
    } catch (err) {
      this.status = 'disconnected';
      this.lastError = err.message;
      this.client = null;
      this._resolveReadyWaiters(false);
    }

    return this.getStatus();
  }

  async logout() {
    if (this.client) {
      try {
        await this.client.logout();
      } catch {
        // ignore logout error if frame already detached
      }
      try {
        await this.client.destroy();
      } catch {
        // ignore destroy error
      }
      this.client = null;
    }
    this.cleanupStaleBrowserLocks();
    this.status = 'disconnected';
    this.qrDataUrl = null;
    this.connectedInfo = null;
    this.lastError = '';
    this._resolveReadyWaiters(false);
    return this.getStatus();
  }

  async reconnect() {
    await this.destroyKeepSession();
    return this.init();
  }

  formatTemplate(template, vars) {
    return String(template || '')
      .replace(/\{customer\}/gi, vars.customer || 'Customer')
      .replace(/\{invoice_no\}/gi, vars.invoice_no || '')
      .replace(/\{total\}/gi, String(vars.total ?? '0'))
      .replace(/\{shop\}/gi, vars.shop || 'BEAUTY & MORE');
  }

  async _sendViaWwebjs(norm, text, pdfBuffer, filename) {
    const { MessageMedia } = require('whatsapp-web.js');
    let chatId = `${norm}@c.us`;
    try {
      const numberDetails = await this.client.getNumberId(norm);
      if (numberDetails && numberDetails._serialized) {
        chatId = numberDetails._serialized;
      }
    } catch {
      // Fallback to @c.us if getNumberId isn't available or throws
    }

    if (pdfBuffer) {
      const media = new MessageMedia(
        'application/pdf',
        Buffer.from(pdfBuffer).toString('base64'),
        filename
      );
      await this.client.sendMessage(chatId, media, { caption: text, sendSeen: false });
    } else {
      await this.client.sendMessage(chatId, text, { sendSeen: false });
    }
    return { ok: true, phone: norm };
  }

  _isDetachedError(err) {
    const msg = String(err?.message || err || '');
    return /detached Frame|Execution context was destroyed|Session closed|Target closed|Protocol error/i.test(
      msg
    );
  }

  async sendMessage({ phone, text, pdfBuffer = null, filename = 'invoice.pdf' }) {
    const norm = normalizePhone(phone);
    if (!norm || norm.length < 10) {
      throw new Error('Valid customer phone number is required');
    }

    if (this.customTransport) {
      return this.customTransport({ phone: norm, text, pdfBuffer, filename });
    }

    if (!this.client || this.status !== 'connected') {
      throw new Error('WhatsApp is not connected. Please scan the QR code on the WhatsApp page.');
    }

    try {
      return await this._sendViaWwebjs(norm, text, pdfBuffer, filename);
    } catch (err) {
      if (!this._isDetachedError(err)) {
        throw err;
      }
      // Recover automatically once when Puppeteer frame detaches or page reloads
      await this.reconnect();
      const ready = await this.waitForReady(20000);
      if (!ready || !this.client || this.status !== 'connected') {
        throw new Error(
          'WhatsApp browser frame detached and needs reconnection on the WhatsApp page.'
        );
      }
      return await this._sendViaWwebjs(norm, text, pdfBuffer, filename);
    }
  }

  clearQueue() {
    this.queue = [];
  }

  async waitForIdle() {
    while (this.processing || this.queue.length > 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  enqueueSaleInvoice(saleId, phoneOverride = null) {
    this.queue.push({ kind: 'sale', id: saleId, phoneOverride });
    this.processQueue().catch(() => {});
  }

  enqueueReturnSlip(returnId, phoneOverride = null) {
    this.queue.push({ kind: 'return', id: returnId, phoneOverride });
    this.processQueue().catch(() => {});
  }

  async processQueue() {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift();
        if (job.kind === 'sale') {
          await this.deliverSaleInvoiceNow(job.id, job.phoneOverride);
        } else if (job.kind === 'return') {
          await this.deliverReturnSlipNow(job.id, job.phoneOverride);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  async deliverSaleInvoiceNow(saleId, phoneOverride = null) {
    const db = getDb();
    if (!db || !db.open) return { ok: false, error: 'Database closed' };
    const sale = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
    if (!sale) return { ok: false, error: 'Sale not found' };

    const targetPhone = normalizePhone(phoneOverride || sale.customer_phone);
    if (!targetPhone) {
      db.prepare(`UPDATE sales SET whatsapp_status = 'not_applicable' WHERE id = ?`).run(saleId);
      return { ok: false, error: 'No customer phone' };
    }

    const settings = getSettingsMap(db);
    const caption = this.formatTemplate(
      settings.whatsapp_template ||
        'Namaste {customer}! Thank you for shopping at {shop}. Your bill {invoice_no} for Rs. {total} is attached.',
      {
        customer: sale.customer_name || 'Customer',
        invoice_no: sale.invoice_no,
        total: Number(sale.net_paid || sale.grand_total || 0).toFixed(2),
        shop: settings.shop_name || 'BEAUTY & MORE',
      }
    );

    try {
      const pdfBuffer = await generateInvoicePDFBuffer(saleId, db);
      await this.sendMessage({
        phone: targetPhone,
        text: caption,
        pdfBuffer,
        filename: `${sale.invoice_no}.pdf`,
      });

      if (!db.open) return { ok: false, error: 'Database closed' };
      db.prepare(
        `UPDATE sales SET whatsapp_status = 'sent', whatsapp_error = '', whatsapp_sent_at = datetime('now', 'localtime') WHERE id = ?`
      ).run(saleId);

      db.prepare(
        `INSERT INTO whatsapp_log (sale_id, phone, message_text, status, sent_at) VALUES (?, ?, ?, 'sent', datetime('now', 'localtime'))`
      ).run(saleId, targetPhone, caption);

      return { ok: true, phone: targetPhone };
    } catch (err) {
      const errMsg = err.message || 'Send failed';
      if (!db.open) return { ok: false, error: errMsg };
      db.prepare(
        `UPDATE sales SET whatsapp_status = 'failed', whatsapp_error = ? WHERE id = ?`
      ).run(errMsg, saleId);

      db.prepare(
        `INSERT INTO whatsapp_log (sale_id, phone, message_text, status, error_message) VALUES (?, ?, ?, 'failed', ?)`
      ).run(saleId, targetPhone, caption, errMsg);

      return { ok: false, error: errMsg };
    }
  }

  async deliverReturnSlipNow(returnId, phoneOverride = null) {
    const db = getDb();
    if (!db || !db.open) return { ok: false, error: 'Database closed' };
    const ret = db
      .prepare(
        `SELECT sr.*, s.invoice_no FROM sales_returns sr JOIN sales s ON s.id = sr.sale_id WHERE sr.id = ?`
      )
      .get(returnId);
    if (!ret) return { ok: false, error: 'Return not found' };

    const targetPhone = normalizePhone(phoneOverride || ret.customer_phone);
    if (!targetPhone) return { ok: false, error: 'No customer phone' };

    const settings = getSettingsMap(db);
    const caption = this.formatTemplate(
      settings.whatsapp_return_template ||
        'Namaste {customer}! Your return slip {invoice_no} for Rs. {total} at {shop} is attached.',
      {
        customer: ret.customer_name || 'Customer',
        invoice_no: ret.return_no,
        total: Number(ret.refund_amount || 0).toFixed(2),
        shop: settings.shop_name || 'BEAUTY & MORE',
      }
    );

    try {
      const pdfBuffer = await generateReturnSlipPDFBuffer(returnId, db);
      await this.sendMessage({
        phone: targetPhone,
        text: caption,
        pdfBuffer,
        filename: `${ret.return_no}.pdf`,
      });
      if (!db.open) return { ok: false, error: 'Database closed' };
      db.prepare(
        `INSERT INTO whatsapp_log (return_id, phone, message_text, status, sent_at) VALUES (?, ?, ?, 'sent', datetime('now', 'localtime'))`
      ).run(returnId, targetPhone, caption);
      return { ok: true };
    } catch (err) {
      if (!db.open) return { ok: false, error: err.message };
      db.prepare(
        `INSERT INTO whatsapp_log (return_id, phone, message_text, status, error_message) VALUES (?, ?, ?, 'failed', ?)`
      ).run(returnId, targetPhone, caption, err.message || 'Send failed');
      return { ok: false, error: err.message };
    }
  }

  async retryAllFailed() {
    const db = getDb();
    const failed = db
      .prepare(`SELECT id FROM sales WHERE whatsapp_status = 'failed' ORDER BY id ASC`)
      .all();
    const results = [];
    for (const s of failed) {
      results.push({ saleId: s.id, ...(await this.deliverSaleInvoiceNow(s.id)) });
    }
    return results;
  }
}

const whatsappService = new WhatsAppService();

module.exports = {
  WhatsAppService,
  whatsappService,
};
