const path = require('path');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const { getDb } = require('../db/connection');
const { getSettingsMap } = require('../routes/settings');
const { displayPhone } = require('./phone');
const { getUploadsDir } = require('./appPaths');

const PAGE_WIDTH = 226;
const MARGIN = 15;
const USABLE_WIDTH = 196;

function drawDottedLine(doc, y) {
  doc
    .save()
    .lineWidth(0.6)
    .dash(1.5, { space: 2 })
    .moveTo(MARGIN, y)
    .lineTo(PAGE_WIDTH - MARGIN, y)
    .stroke('#333333')
    .undash()
    .restore();
}

function fmtMoney(n) {
  return Number(n || 0).toFixed(2);
}

function formatDateTime(ts) {
  const d = ts ? new Date(String(ts).replace(' ', 'T')) : new Date();
  if (Number.isNaN(d.getTime())) {
    return { dateStr: String(ts || ''), timeStr: '' };
  }
  const dateStr = d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timeStr = d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  return { dateStr, timeStr };
}

function buildInvoicePdfBufferFromData({ sale, items, settings, productTypes }) {
  return new Promise((resolve, reject) => {
    try {
      const isEstimate = sale.bill_type === 'estimate';
      const dynamicHeight = Math.max(
        420,
        360 + items.length * 30 + (isEstimate ? 0 : 45) + (settings.bill_footer_text ? 45 : 20)
      );

      const doc = new PDFDocument({
        size: [PAGE_WIDTH, dynamicHeight],
        margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
      });

      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      let y = MARGIN;

      // 1. "Estimate" heading (estimated bills only)
      if (isEstimate) {
        doc
          .font('Helvetica-Bold')
          .fontSize(11)
          .fillColor('#000000')
          .text('ESTIMATE', MARGIN, y, { width: USABLE_WIDTH, align: 'center' });
        y += 15;
      }

      // 2. Logo (fallback to shop name text) & sub-heading line
      const logoRel = settings.shop_logo_path || '';
      const cleanRel = logoRel.replace(/^\/+/, '');
      let logoAbs = '';
      if (cleanRel) {
        const uploadsCandidate = path.join(getUploadsDir(), cleanRel.replace(/^uploads[\\/]/, ''));
        const repoCandidate = path.join(__dirname, '..', '..', cleanRel);
        logoAbs = fs.existsSync(uploadsCandidate) ? uploadsCandidate : repoCandidate;
      }
      if (logoAbs && fs.existsSync(logoAbs)) {
        try {
          doc.image(logoAbs, MARGIN + USABLE_WIDTH / 2 - 24, y, { fit: [48, 36] });
          y += 40;
        } catch {
          doc
            .font('Helvetica-Bold')
            .fontSize(13)
            .text(settings.shop_name || '', MARGIN, y, {
              width: USABLE_WIDTH,
              align: 'center',
            });
          y += 16;
        }
      } else if (settings.shop_name) {
        doc
          .font('Helvetica-Bold')
          .fontSize(13)
          .fillColor('#000000')
          .text(settings.shop_name, MARGIN, y, {
            width: USABLE_WIDTH,
            align: 'center',
          });
        y += 16;
      }

      if (settings.shop_sub_heading) {
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .text(settings.shop_sub_heading, MARGIN, y, {
            width: USABLE_WIDTH,
            align: 'center',
          });
        y += 11;
      }

      // 3. "Retail Invoice" (GST bills)
      if (!isEstimate) {
        doc
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .text('Retail Invoice', MARGIN, y, { width: USABLE_WIDTH, align: 'center' });
        y += 12;
      }

      // 4. Shop info block
      const shopLines = [
        settings.shop_address_line1,
        settings.shop_address_line2,
        settings.shop_phone ? `Ph: ${settings.shop_phone}` : '',
        !isEstimate && settings.shop_gstin ? `GSTIN: ${settings.shop_gstin}` : '',
        settings.shop_instagram ? `IG: ${settings.shop_instagram}` : '',
      ].filter(Boolean);

      doc.font('Helvetica').fontSize(7.5);
      for (const line of shopLines) {
        doc.text(line, MARGIN, y, { width: USABLE_WIDTH, align: 'center' });
        y += 10;
      }

      y += 2;
      drawDottedLine(doc, y);
      y += 6;

      // 5. Invoice no / date / payment mode / time
      const { dateStr, timeStr } = formatDateTime(sale.created_at);
      doc.font('Helvetica-Bold').fontSize(7.5);
      doc.text(`Inv: ${sale.invoice_no}`, MARGIN, y, { width: 112 });
      doc.font('Helvetica').text(`Date: ${dateStr}`, MARGIN + 112, y, {
        width: USABLE_WIDTH - 112,
        align: 'right',
      });
      y += 10;

      doc.text(`Pay: ${String(sale.payment_mode || 'cash').toUpperCase()}`, MARGIN, y, {
        width: 100,
      });
      doc.text(`Time: ${timeStr}`, MARGIN + 100, y, {
        width: USABLE_WIDTH - 100,
        align: 'right',
      });
      y += 11;

      // 6. Customer name / phone / salesperson
      if (sale.customer_name || sale.customer_phone) {
        doc.text(
          `Cust: ${sale.customer_name || 'Walk-in'}${
            sale.customer_phone ? ` (${displayPhone(sale.customer_phone)})` : ''
          }`,
          MARGIN,
          y,
          { width: USABLE_WIDTH }
        );
        y += 10;
      }
      if (!isEstimate && sale.customer_gstin) {
        doc.text(`Cust GSTIN: ${sale.customer_gstin}`, MARGIN, y, { width: USABLE_WIDTH });
        y += 10;
      }
      doc.text(`Staff: ${sale.salesperson_name || 'Admin (No Commission)'}`, MARGIN, y, {
        width: USABLE_WIDTH,
      });
      y += 11;

      drawDottedLine(doc, y);
      y += 6;

      // 7. Item table header (Item, Qty, MRP)
      doc.font('Helvetica-Bold').fontSize(7.5);
      doc.text('Item', MARGIN, y, { width: 112 });
      doc.text('Qty', MARGIN + 112, y, { width: 28, align: 'center' });
      doc.text('MRP/Amt', MARGIN + 140, y, { width: 56, align: 'right' });
      y += 11;
      drawDottedLine(doc, y);
      y += 5;

      // Item rows
      doc.font('Helvetica').fontSize(7.5);
      for (const it of items) {
        const variantPart = [it.size, it.colour].filter(Boolean).join(' ');
        const title = variantPart ? `${it.product_name} (${variantPart})` : it.product_name;
        const mrpLine = Number(it.mrp) > Number(it.unit_price)
          ? `MRP ${fmtMoney(it.mrp)} -> ${fmtMoney(it.net_line_amount)}`
          : fmtMoney(it.net_line_amount);

        const titleHeight = doc.heightOfString(title, { width: 110 });
        doc.text(title, MARGIN, y, { width: 110 });
        doc.text(String(it.qty), MARGIN + 112, y, { width: 28, align: 'center' });
        doc.text(fmtMoney(it.line_total), MARGIN + 140, y, { width: 56, align: 'right' });
        y += Math.max(10, titleHeight + 1);

        if (Number(it.mrp) > Number(it.unit_price) || Number(it.item_discount_amount) > 0 || (!isEstimate && Number(it.gst_rate) > 0)) {
          doc.fontSize(6.5).fillColor('#444444');
          const subParts = [];
          if (Number(it.mrp) > Number(it.unit_price)) subParts.push(`MRP ${fmtMoney(it.mrp)}`);
          if (Number(it.item_discount_amount) > 0) subParts.push(`Disc -${fmtMoney(it.item_discount_amount)}`);
          if (!isEstimate && Number(it.gst_rate) > 0) subParts.push(`GST ${it.gst_rate}%`);
          doc.text(subParts.join(' | '), MARGIN + 2, y, { width: USABLE_WIDTH - 2 });
          y += 9;
          doc.fontSize(7.5).fillColor('#000000');
        }
      }

      y += 2;
      drawDottedLine(doc, y);
      y += 6;

      const row = (label, value, bold = false) => {
        doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 8.5 : 7.5);
        doc.text(label, MARGIN, y, { width: 120 });
        doc.text(value, MARGIN + 120, y, { width: USABLE_WIDTH - 120, align: 'right' });
        y += bold ? 12 : 10;
      };

      // Total Items row
      row('Total Items', String(sale.total_items));

      const totalSaving = Math.max(0, Number(sale.total_mrp || 0) - Number(sale.grand_total || 0));
      if (totalSaving > 0) {
        row('Total Saving', fmtMoney(totalSaving));
      }
      if (Number(sale.discount_amount || 0) > 0) {
        row('Discount', `-${fmtMoney(sale.discount_amount)}`);
      }

      // Total GST (only for GST bills and when > 0; Estimated bills show no GST breakdown)
      if (!isEstimate && Number(sale.total_gst || 0) > 0) {
        if (sale.billing_state === 'interstate') {
          row('IGST (Incl.)', fmtMoney(sale.igst_amount));
        } else {
          row('CGST + SGST (Incl.)', `${fmtMoney(sale.cgst_amount)} + ${fmtMoney(sale.sgst_amount)}`);
        }
        row('Total GST (Incl.)', fmtMoney(sale.total_gst));
      }

      if (Number(sale.round_off || 0) !== 0) {
        row('Round Off', fmtMoney(sale.round_off));
      }

      drawDottedLine(doc, y);
      y += 5;
      row('GRAND TOTAL', `Rs. ${fmtMoney(sale.grand_total)}`, true);

      if (Number(sale.exchange_credit_used || 0) > 0) {
        row('Exchange Balance Used', `-${fmtMoney(sale.exchange_credit_used)}`);
      }
      row('NET PAID', `Rs. ${fmtMoney(sale.net_paid)}`, true);

      if (sale.payment_mode === 'split') {
        doc.font('Helvetica').fontSize(6.8);
        doc.text(
          `Split: Cash ${fmtMoney(sale.split_cash)} | UPI ${fmtMoney(sale.split_upi)} | Card ${fmtMoney(sale.split_card)}`,
          MARGIN,
          y,
          { width: USABLE_WIDTH }
        );
        y += 9;
      }

      y += 3;
      drawDottedLine(doc, y);
      y += 6;

      // Footer policy text from Settings (not hardcoded/overridden)
      if (settings.bill_footer_text) {
        doc
          .font('Helvetica')
          .fontSize(7)
          .text(settings.bill_footer_text, MARGIN, y, {
            width: USABLE_WIDTH,
            align: 'center',
          });
        y += doc.heightOfString(settings.bill_footer_text, { width: USABLE_WIDTH }) + 4;
      }

      // Return policy summary per type on bill footer if configured
      if (Array.isArray(productTypes) && productTypes.length > 0) {
        const policySummary = productTypes
          .filter((pt) => pt.is_active)
          .map((pt) => {
            const pText =
              pt.return_policy === 'no_return'
                ? 'No Return'
                : pt.return_policy === 'exchange_only'
                ? `Exchange ${pt.return_window_days}d`
                : `Return ${pt.return_window_days}d`;
            return `${pt.name}: ${pText}`;
          })
          .join(' | ');
        if (policySummary) {
          doc
            .font('Helvetica')
            .fontSize(6.2)
            .fillColor('#333333')
            .text(policySummary, MARGIN, y, { width: USABLE_WIDTH, align: 'center' });
          y += doc.heightOfString(policySummary, { width: USABLE_WIDTH }) + 4;
        }
      }

      doc
        .font('Helvetica-Bold')
        .fontSize(7.5)
        .fillColor('#000000')
        .text('Thank you for shopping with us!', MARGIN, y, {
          width: USABLE_WIDTH,
          align: 'center',
        });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

async function generateInvoicePDFBuffer(saleId, db = getDb()) {
  const sale = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
  if (!sale) {
    throw Object.assign(new Error('Sale not found'), { status: 404 });
  }
  const items = db
    .prepare(`SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id ASC`)
    .all(saleId);
  const settings = getSettingsMap(db);
  const productTypes = db.prepare(`SELECT * FROM product_types WHERE is_active = 1 ORDER BY sort_order ASC`).all();
  return buildInvoicePdfBufferFromData({ sale, items, settings, productTypes });
}

async function generateInvoicePDF(saleId, res, db = getDb()) {
  const sale = db.prepare(`SELECT invoice_no FROM sales WHERE id = ?`).get(saleId);
  if (!sale) {
    return res.status(404).json({ error: 'Sale not found' });
  }
  const buf = await generateInvoicePDFBuffer(saleId, db);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${sale.invoice_no}.pdf"`);
  return res.send(buf);
}

/**
 * 80mm Return / Credit Note Slip PDF
 */
async function generateReturnSlipPDFBuffer(returnId, db = getDb()) {
  const ret = db
    .prepare(
      `SELECT sr.*, s.invoice_no, s.bill_type, p.name AS product_name, pv.size, pv.colour, pv.barcode
       FROM sales_returns sr
       LEFT JOIN sales s ON s.id = sr.sale_id
       LEFT JOIN products p ON p.id = sr.product_id
       LEFT JOIN product_variants pv ON pv.id = sr.variant_id
       WHERE sr.id = ?`
    )
    .get(returnId);
  if (!ret) {
    throw Object.assign(new Error('Sales return not found'), { status: 404 });
  }
  const settings = getSettingsMap(db);

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: [PAGE_WIDTH, 360],
        margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
      });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      let y = MARGIN;
      doc
        .font('Helvetica-Bold')
        .fontSize(12)
        .text(settings.shop_name || '', MARGIN, y, {
          width: USABLE_WIDTH,
          align: 'center',
        });
      y += 15;
      doc
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(ret.bill_type === 'gst' ? 'CREDIT NOTE / RETURN SLIP' : 'RETURN / EXCHANGE SLIP', MARGIN, y, {
          width: USABLE_WIDTH,
          align: 'center',
        });
      y += 14;
      drawDottedLine(doc, y);
      y += 7;

      const lines = [
        `Return No: ${ret.return_no}${ret.is_manual ? ' (MANUAL)' : ''}`,
        `Orig Invoice: ${ret.invoice_no || 'Manual / Not Listed'}`,
        `Date: ${ret.created_at}`,
        `Customer: ${ret.customer_name || 'Walk-in'} ${ret.customer_phone ? `(${displayPhone(ret.customer_phone)})` : ''}`,
        `Item: ${ret.product_name || 'Manual Item'} ${[ret.size, ret.colour].filter(Boolean).join(' ')}`,
        `Qty: ${ret.qty} | Condition: ${String(ret.return_type).toUpperCase()}`,
        `Discount carried: ${Number(ret.discount_carried_pct || 0).toFixed(2)}%`,
        `Method: ${ret.refund_method === 'exchange' ? 'Exchange Store Credit' : 'Cash Refund'}`,
      ];
      doc.font('Helvetica').fontSize(8);
      for (const l of lines) {
        doc.text(l, MARGIN, y, { width: USABLE_WIDTH });
        y += 12;
      }

      if (ret.bill_type === 'gst' && Number(ret.gst_reversed) > 0) {
        doc.text(
          `Taxable: ${fmtMoney(ret.taxable_reversed)} | GST Reversed: ${fmtMoney(ret.gst_reversed)}`,
          MARGIN,
          y,
          { width: USABLE_WIDTH }
        );
        y += 12;
      }

      y += 3;
      drawDottedLine(doc, y);
      y += 7;
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .text(`REFUND / CREDIT: Rs. ${fmtMoney(ret.refund_amount)}`, MARGIN, y, {
          width: USABLE_WIDTH,
          align: 'center',
        });
      y += 16;
      if (ret.reason) {
        doc.font('Helvetica').fontSize(7.5).text(`Reason: ${ret.reason}`, MARGIN, y, {
          width: USABLE_WIDTH,
        });
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = {
  PAGE_WIDTH,
  MARGIN,
  USABLE_WIDTH,
  generateInvoicePDF,
  generateInvoicePDFBuffer,
  generateReturnSlipPDFBuffer,
};
