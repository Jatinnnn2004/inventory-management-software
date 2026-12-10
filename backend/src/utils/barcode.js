const JsBarcode = require('jsbarcode');
const PDFDocument = require('pdfkit');

/**
 * BARCODE DESIGN DECISION (Krishna Collection):
 * 1. Cosmetics: Uses the manufacturer's existing barcode printed on the item.
 *    There is one barcode per product (stored on its single default variant in
 *    `product_variants`), and stock is tracked by quantity (`stock_qty`).
 * 2. Artificial Jewellery & Undergarments (generated-barcode types):
 *    - By default (`generated_barcode_format = 'numeric'`), new generated barcodes
 *      are numeric-only (e.g. `100001`, `100002`, ...) so Code128 uses Subset C
 *      (double density, ~half width) to fit cleanly on 35x15mm thermal-transfer labels.
 *      When `generated_barcode_format = 'prefixed'`, barcodes use `<prefix>000001`.
 *      Existing barcodes are never altered.
 *    - When `unique_barcode_per_piece = true`, every physical piece added to stock
 *      gets a unique `piece_barcode` in `product_pieces`.
 */

const MM_TO_PT = 2.835;
const MIN_MODULE_MM = 0.25;
const MIN_QUIET_ZONE_MM = 1.5;

/**
 * Atomically allocate the next sequential barcode.
 * Supports numeric-only (default for compact 35x15mm Code128C) or prefixed (KJ/KU).
 */
function generateNextBarcode(db, prefix = 'KP', format = null) {
  let barcodeFormat = format;
  if (!barcodeFormat) {
    const row = db
      .prepare(`SELECT value FROM settings WHERE key = 'generated_barcode_format'`)
      .get();
    barcodeFormat = row?.value === 'prefixed' ? 'prefixed' : 'numeric';
  }

  if (barcodeFormat === 'numeric') {
    db.prepare(
      `INSERT OR IGNORE INTO barcode_sequences (prefix, last_number) VALUES ('NUM', 100000)`
    ).run();

    let candidate = '';
    while (true) {
      const row = db
        .prepare(`SELECT last_number FROM barcode_sequences WHERE prefix = 'NUM'`)
        .get();
      const nextNum = (row ? row.last_number : 100000) + 1;
      db.prepare(`UPDATE barcode_sequences SET last_number = ? WHERE prefix = 'NUM'`).run(nextNum);
      candidate = String(nextNum);
      const clash = db
        .prepare(`SELECT id FROM product_variants WHERE barcode = ?`)
        .get(candidate);
      if (!clash) break;
    }
    return candidate;
  }

  const cleanPrefix =
    String(prefix || 'KP')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '') || 'KP';

  db.prepare(
    `INSERT OR IGNORE INTO barcode_sequences (prefix, last_number) VALUES (?, 0)`
  ).run(cleanPrefix);

  let candidate = '';
  while (true) {
    const row = db
      .prepare(`SELECT last_number FROM barcode_sequences WHERE prefix = ?`)
      .get(cleanPrefix);
    const nextNum = (row ? row.last_number : 0) + 1;
    db.prepare(`UPDATE barcode_sequences SET last_number = ? WHERE prefix = ?`).run(
      nextNum,
      cleanPrefix
    );
    candidate = `${cleanPrefix}${String(nextNum).padStart(6, '0')}`;
    const clash = db
      .prepare(`SELECT id FROM product_variants WHERE barcode = ?`)
      .get(candidate);
    if (!clash) break;
  }
  return candidate;
}

function createPiecesForVariant(db, { productId, variantId, baseBarcode, qty }) {
  const count = parseInt(qty, 10);
  if (!Number.isInteger(count) || count <= 0) return [];

  const existingCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM product_pieces WHERE variant_id = ?`)
    .get(variantId);
  let seq = existingCountRow ? existingCountRow.cnt : 0;

  const insertPiece = db.prepare(
    `INSERT INTO product_pieces (product_id, variant_id, piece_barcode, status) VALUES (?, ?, ?, 'in_stock')`
  );
  const created = [];
  for (let i = 0; i < count; i += 1) {
    seq += 1;
    let pieceCode = `${baseBarcode}-${String(seq).padStart(3, '0')}`;
    while (
      db.prepare(`SELECT id FROM product_pieces WHERE piece_barcode = ?`).get(pieceCode)
    ) {
      seq += 1;
      pieceCode = `${baseBarcode}-${String(seq).padStart(3, '0')}`;
    }
    const info = insertPiece.run(productId, variantId, pieceCode);
    created.push({ id: info.lastInsertRowid, piece_barcode: pieceCode });
  }
  return created;
}

function encodeCode128Rects(value) {
  const rects = [];
  let totalModules = 0;

  const canvasMock = {
    width: 0,
    height: 0,
    getContext() {
      let tx = 0;
      return {
        fillStyle: '#000000',
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save() {},
        restore() {},
        translate(dx) {
          tx += dx || 0;
        },
        fillRect(rx, ry, rw, rh) {
          if (
            rw > 0 &&
            rh > 0 &&
            this.fillStyle &&
            String(this.fillStyle).toLowerCase() !== '#ffffff'
          ) {
            rects.push({ rx: rx + tx, ry, rw, rh });
          }
        },
        clearRect() {},
        fillText() {},
        measureText(t) {
          return { width: String(t || '').length * 6 };
        },
      };
    },
  };

  JsBarcode(canvasMock, String(value), {
    format: 'CODE128',
    displayValue: false,
    margin: 0,
    width: 1,
    height: 40,
    background: '#ffffff',
    lineColor: '#000000',
  });

  totalModules = canvasMock.width || 60;
  return { rects, totalModules };
}

function resolveLabelGeometry(settingsMap = {}) {
  const labelWidthMm = Number(settingsMap.label_width_mm || 35);
  const labelHeightMm = Number(settingsMap.label_height_mm || 15);
  const columns = Math.max(1, parseInt(settingsMap.label_columns || '2', 10));
  const gapMm = Number(settingsMap.label_gap_mm ?? 3);
  const verticalGapMm = Number(settingsMap.label_vertical_gap_mm ?? 3);
  const marginLeftMm = Number(settingsMap.label_margin_left_mm ?? 1);
  const hasRightMargin =
    settingsMap.label_margin_right_mm !== undefined &&
    settingsMap.label_margin_right_mm !== null &&
    settingsMap.label_margin_right_mm !== '';
  const marginRightMm = hasRightMargin
    ? Math.max(0, Number(settingsMap.label_margin_right_mm))
    : marginLeftMm;
  const marginTopMm = Number(settingsMap.label_margin_top_mm ?? 0.5);
  const dpi = Number(settingsMap.label_dpi || 203) === 300 ? 300 : 203;
  const rollWidthMm =
    marginLeftMm +
    columns * labelWidthMm +
    Math.max(0, columns - 1) * gapMm +
    marginRightMm;

  return {
    labelWidthMm,
    labelHeightMm,
    columns,
    gapMm,
    verticalGapMm,
    marginLeftMm,
    marginRightMm,
    marginTopMm,
    dpi,
    rollWidthMm: Number(rollWidthMm.toFixed(2)),
  };
}

/**
 * Evaluate whether a barcode fits cleanly on the configured label with:
 * - module width = whole number of printer dots >= 0.25 mm
 * - quiet zone >= 1.5 mm on each side
 */
function checkLabelBarcodeFit(value, settingsMap = {}) {
  const geom = resolveLabelGeometry(settingsMap);
  const dotMm = 25.4 / geom.dpi;
  const minDots = Math.ceil(MIN_MODULE_MM / dotMm);
  const { totalModules } = encodeCode128Rects(value);

  const usableMm = Math.max(0, geom.labelWidthMm - 2 * MIN_QUIET_ZONE_MM);
  const maxDotsPerModule = Math.floor(usableMm / (totalModules * dotMm));
  const fits = maxDotsPerModule >= minDots;

  // Keep barcode bars compact at standard minimum module width instead of stretching edge-to-edge
  const chosenDots = minDots;
  const moduleWidthMm = chosenDots * dotMm;
  const barcodeWidthMm = totalModules * moduleWidthMm;
  const quietZoneMm = (geom.labelWidthMm - barcodeWidthMm) / 2;

  return {
    barcode: String(value),
    fits,
    warning: fits
      ? null
      : `Barcode "${value}" is too long for ${geom.labelWidthMm}mm label at >=0.25mm/module with 1.5mm quiet zones (needs ${(totalModules * minDots * dotMm + 3).toFixed(1)}mm).`,
    dpi: geom.dpi,
    totalModules,
    dotsPerModule: chosenDots,
    moduleWidthMm: Number(moduleWidthMm.toFixed(4)),
    barcodeWidthMm: Number(barcodeWidthMm.toFixed(2)),
    quietZoneMm: Number(quietZoneMm.toFixed(2)),
  };
}

/**
 * Draw Code128 barcode at exact printer-dot-aligned module width, centered horizontally in the label.
 */
function drawCode128OnPdf(doc, value, labelX, y, labelWidthPt, targetHeightPt, settingsMap = {}) {
  const { rects, totalModules } = encodeCode128Rects(value);
  const fit = checkLabelBarcodeFit(value, settingsMap);

  // Keep barcode width compact even for long scanned barcodes (at least 3mm quiet zone / <=78% label width)
  const maxWidthPt = Math.min(
    labelWidthPt * 0.78,
    Math.max(20, labelWidthPt - 2 * 3.0 * MM_TO_PT)
  );
  const exactWidthPt = fit.barcodeWidthMm * MM_TO_PT;
  const drawWidthPt = exactWidthPt <= maxWidthPt ? exactWidthPt : maxWidthPt;
  const scaleX = drawWidthPt / totalModules;
  const startX = labelX + (labelWidthPt - drawWidthPt) / 2;

  doc.save();
  doc.fillColor('#000000');
  for (const r of rects) {
    doc.rect(startX + r.rx * scaleX, y, r.rw * scaleX, targetHeightPt).fill();
  }
  doc.restore();

  return fit;
}

function truncateText(str, maxLen) {
  const s = String(str || '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
}

function compactSizeColour(size, colour) {
  const shortColourMap = {
    black: 'Blk',
    white: 'Wht',
    skin: 'Skn',
    maroon: 'Mrn',
    navy: 'Nvy',
    beige: 'Bge',
    brown: 'Brn',
  };
  const s = String(size || '').trim();
  const cRaw = String(colour || '').trim();
  const c = shortColourMap[cRaw.toLowerCase()] || cRaw;
  return [s, c].filter(Boolean).join(' ');
}

/**
 * Generate thermal-transfer label PDF (default 35mm x 15mm, 2-up, exact pt).
 * One page per row; page size = rollWidth x (labelHeight + verticalGap).
 * Odd last label leaves the right column empty.
 */
function generateLabelsPdfBuffer(items, settingsMap = {}, options = {}) {
  return new Promise((resolve, reject) => {
    try {
      const geom = resolveLabelGeometry(settingsMap);
      const calibration = Boolean(options.calibration);

      const showShop = settingsMap.label_show_shop_name === 'true';
      const showProduct = settingsMap.label_show_product_name !== 'false';
      const showSizeColour = settingsMap.label_show_size_colour !== 'false';
      const showBarcodeNum = settingsMap.label_show_barcode_number !== 'false';
      const showPrice = settingsMap.label_show_price !== 'false';
      const shopName = settingsMap.shop_name || 'BEAUTY & MORE';

      const flatLabels = [];
      for (const item of items) {
        const copies = Math.max(1, parseInt(item.copies || 1, 10));
        for (let i = 0; i < copies; i += 1) {
          flatLabels.push(item);
        }
      }

      const pageW = geom.rollWidthMm * MM_TO_PT;
      const labelW = geom.labelWidthMm * MM_TO_PT;
      const labelH = geom.labelHeightMm * MM_TO_PT;
      const gapPt = geom.gapMm * MM_TO_PT;
      const marginLeftPt = geom.marginLeftMm * MM_TO_PT;
      const marginTopPt = geom.marginTopMm * MM_TO_PT;
      const pageH = (geom.labelHeightMm + geom.verticalGapMm) * MM_TO_PT;

      const doc = new PDFDocument({
        size: [pageW, pageH],
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        autoFirstPage: false,
      });

      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const isMini = geom.labelHeightMm <= 18; // 35x15 layout vs larger 50x25 layout

      for (let idx = 0; idx < flatLabels.length; idx += geom.columns) {
        doc.addPage({ size: [pageW, pageH], margins: { top: 0, bottom: 0, left: 0, right: 0 } });

        for (let c = 0; c < geom.columns; c += 1) {
          const item = flatLabels[idx + c];
          if (!item) break; // Odd last label leaves remaining column(s) blank

          const lx = marginLeftPt + c * (labelW + gapPt);
          const ly = marginTopPt;

          if (calibration) {
            // Draw exact label border outline & corner ticks for gap/offset alignment
            const boxH = Math.max(8, Math.min(labelH, pageH - ly - 0.25));
            doc
              .save()
              .lineWidth(0.5)
              .strokeColor('#000000')
              .rect(lx, ly, labelW, boxH)
              .stroke()
              .restore();
          }

          const padX = 2.5;
          const innerW = labelW - padX * 2;
          let cursorY = ly + (isMini ? 1.0 : 2.5);

          if (showShop && !isMini) {
            doc
              .font('Helvetica-Bold')
              .fontSize(5.8)
              .fillColor('#000000')
              .text(truncateText(shopName, 24), lx + padX, cursorY, {
                width: innerW,
                align: 'center',
                lineBreak: false,
              });
            cursorY += 6.8;
          }

          const sizeColour = isMini
            ? compactSizeColour(item.size, item.colour)
            : [item.size, item.colour].filter(Boolean).join(' | ');

          if (showProduct) {
            const rawTitle = item.name || item.product_name || '';
            const title =
              isMini && showSizeColour && sizeColour
                ? `${truncateText(rawTitle, 14)} ${sizeColour}`
                : truncateText(rawTitle, isMini ? 21 : 24);
            doc
              .font('Helvetica-Bold')
              .fontSize(isMini ? 5.5 : 6.8)
              .fillColor('#000000')
              .text(title, lx + padX, cursorY, {
                width: innerW,
                align: 'center',
                lineBreak: false,
              });
            cursorY += isMini ? 6.0 : 7.8;
          } else if (showSizeColour && sizeColour && isMini) {
            doc
              .font('Helvetica')
              .fontSize(5.5)
              .fillColor('#000000')
              .text(truncateText(sizeColour, 20), lx + padX, cursorY, {
                width: innerW,
                align: 'center',
                lineBreak: false,
              });
            cursorY += 6.0;
          }

          if (!isMini && showSizeColour && sizeColour) {
            doc
              .font('Helvetica')
              .fontSize(6.2)
              .fillColor('#000000')
              .text(truncateText(sizeColour, 24), lx + padX, cursorY, {
                width: innerW,
                align: 'center',
                lineBreak: false,
              });
            cursorY += 7.2;
          }

          const numH = showBarcodeNum ? (isMini ? 6.0 : 7.5) : 0;
          const priceH = showPrice ? (isMini ? 8.5 : 9.5) : 0;
          const gapBelowBars = isMini ? 0.8 : 1.0;
          const footerHeight = numH + priceH + gapBelowBars;
          const maxBottomY = Math.min(pageH - 0.3, ly + labelH);
          const maxBarsH = isMini ? 4.5 * MM_TO_PT : 18; // Compact barcode bars only (keeps text/numbers full size)
          const availableBarcodeH = Math.max(8, maxBottomY - cursorY - footerHeight);
          const barcodeH = Math.min(availableBarcodeH, maxBarsH);
          const barcodeValue = item.barcode || item.piece_barcode;

          drawCode128OnPdf(doc, barcodeValue, lx, cursorY, labelW, barcodeH, settingsMap);
          cursorY += barcodeH + gapBelowBars;

          if (showBarcodeNum) {
            doc
              .font('Helvetica')
              .fontSize(isMini ? 5.8 : 6.2)
              .fillColor('#000000');
            const numLineH = doc.currentLineHeight(true);
            const numY = Math.min(cursorY, pageH - numLineH - (showPrice ? priceH : 0.2));
            doc.text(String(barcodeValue), lx + padX, numY, {
              width: innerW,
              align: 'center',
              lineBreak: false,
            });
            cursorY = numY + numH;
          }

          if (showPrice) {
            const priceVal = Number(item.selling_price ?? item.mrp ?? 0).toFixed(0);
            const mrpVal = Number(item.mrp ?? item.selling_price ?? 0).toFixed(0);
            const priceStr =
              !isMini && Number(mrpVal) > Number(priceVal)
                ? `MRP Rs.${mrpVal}  Price Rs.${priceVal}`
                : `Rs.${priceVal}`;
            doc
              .font('Helvetica-Bold')
              .fontSize(isMini ? 6.8 : 7.2)
              .fillColor('#000000');
            const priceLineH = doc.currentLineHeight(true);
            const priceY = Math.min(cursorY, pageH - priceLineH - 0.2);
            doc.text(priceStr, lx + padX, priceY, {
              width: innerW,
              align: 'center',
              lineBreak: false,
            });
          }
        }
      }

      if (flatLabels.length === 0) {
        doc.addPage({ size: [pageW, pageH] });
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function generateCalibrationPdfBuffer(settingsMap = {}) {
  const sampleItems = [
    { name: 'Sample Item 1', size: '34B', colour: 'Black', barcode: '100001', selling_price: 499, copies: 1 },
    { name: 'Sample Item 2', size: '', colour: '', barcode: '100002', selling_price: 299, copies: 1 },
    { name: 'Sample Item 3', size: 'M', colour: 'Skin', barcode: '100003', selling_price: 399, copies: 1 },
    { name: 'Sample Item 4', size: '', colour: '', barcode: '100004', selling_price: 199, copies: 1 },
  ];
  return generateLabelsPdfBuffer(sampleItems, settingsMap, { calibration: true });
}

module.exports = {
  MM_TO_PT,
  MIN_MODULE_MM,
  MIN_QUIET_ZONE_MM,
  generateNextBarcode,
  createPiecesForVariant,
  resolveLabelGeometry,
  checkLabelBarcodeFit,
  drawCode128OnPdf,
  generateLabelsPdfBuffer,
  generateCalibrationPdfBuffer,
};
