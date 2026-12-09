const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { resetDbConnection } = require('../src/db/connection');
const { seedDatabase } = require('../src/db/seed');
const { createApp } = require('../src/app');
const { whatsappService } = require('../src/services/whatsappService');

function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  process.env.DB_PATH = dbPath;
  process.env.JWT_SECRET = 'test-jwt-secret';
  resetDbConnection();
  seedDatabase();

  const app = createApp({ skipSeed: true });
  const server = http.createServer(app);

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const baseUrl = `http://127.0.0.1:${port}`;
      resolve({
        baseUrl,
        dbPath,
        tmpDir,
        async request(method, urlPath, { token, body } = {}) {
          const headers = {};
          if (token) headers.Authorization = `Bearer ${token}`;
          if (body !== undefined) headers['Content-Type'] = 'application/json';
          const res = await fetch(`${baseUrl}${urlPath}`, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
          });
          const contentType = res.headers.get('content-type') || '';
          const data = contentType.includes('application/json')
            ? await res.json()
            : Buffer.from(await res.arrayBuffer());
          return { status: res.status, data, headers: res.headers };
        },
        async close() {
          await new Promise((r) => setImmediate(r));
          whatsappService.clearQueue();
          await whatsappService.waitForIdle();
          await new Promise((r) => server.close(r));
          resetDbConnection();
          fs.rmSync(tmpDir, { recursive: true, force: true });
        },
      });
    });
  });
}

module.exports = { startTestServer };
