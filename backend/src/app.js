const path = require('path');
const fs = require('fs');
const express = require('express');
const cors = require('cors');
const { seedDatabase } = require('./db/seed');
const { errorHandler } = require('./middleware/errorHandler');
const authRoutes = require('./routes/auth');
const { router: settingsRoutes } = require('./routes/settings');
const productRoutes = require('./routes/products');
const labelRoutes = require('./routes/labels');
const purchaseRoutes = require('./routes/purchases');
const { router: salesRoutes, setOnSaleCreatedHook } = require('./routes/sales');
const whatsappRoutes = require('./routes/whatsapp');
const { router: salesReturnsRoutes } = require('./routes/salesReturns');
const customerRoutes = require('./routes/customers');
const employeeRoutes = require('./routes/employees');
const expenseRoutes = require('./routes/expenses');
const reportRoutes = require('./routes/reports');
const importExportRoutes = require('./routes/importExport');
const trashRoutes = require('./routes/trash');
const updatesRoutes = require('./routes/updates');
const { whatsappService } = require('./services/whatsappService');
const { getUploadsDir } = require('./utils/appPaths');

function createApp(options = {}) {
  if (!options.skipSeed) {
    seedDatabase();
  }

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true }));

  const uploadsDir = getUploadsDir();
  fs.mkdirSync(uploadsDir, { recursive: true });
  app.use('/uploads', express.static(uploadsDir));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, shop: 'Beauty & More' });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/products', productRoutes);
  app.use('/api/labels', labelRoutes);
  app.use('/api/purchases', purchaseRoutes);
  setOnSaleCreatedHook((saleId) => whatsappService.enqueueSaleInvoice(saleId));

  app.use('/api/sales', salesRoutes);
  app.use('/api/whatsapp', whatsappRoutes);
  app.use('/api/sales-returns', salesReturnsRoutes);
  app.use('/api/customers', customerRoutes);
  app.use('/api/employees', employeeRoutes);
  app.use('/api/expenses', expenseRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/import-export', importExportRoutes);
  app.use('/api/trash', trashRoutes);
  app.use('/api/updates', updatesRoutes);

  // Serve built frontend in production if present
  const frontendDist = path.join(__dirname, '..', '..', 'frontend', 'dist');
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get(/^\/(?!api|uploads).*/, (req, res) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
