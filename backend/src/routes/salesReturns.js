const express = require('express');
const bcrypt = require('bcrypt');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { normalizePhone } = require('../utils/phone');
const { round2 } = require('../utils/gst');
const { generateReturnSlipPDFBuffer } = require('../utils/invoicePdf');
const { whatsappService } = require('../services/whatsappService');
const { getSettingsMap } = require('./settings');
const { restoreAllocatedLots, unrestoreAllocatedLots, createOpeningOrManualLot, getDefaultBillTypeSetting } = require('../utils/lots');
const { logAudit } = require('../utils/audit');
const { handleReturnPeriodAdjustment } = require('../utils/commission');

const router = express.Router();

function nextReturnNo(db) {
  const today = new Date();
  const ymd = `${today.getFullYear()}${String(today.getMonth() + 1).padStart(2, '0')}${String(
    today.getDate()
  ).padStart(2, '0')}`;
  const prefix = `RET-${ymd}-`;
  const row = db
    .prepare(`SELECT return_no FROM sales_returns WHERE return_no LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${prefix}%`);
  const lastSeq = row ? parseInt(row.return_no.slice(prefix.length), 10) || 0 : 0;
  return `${prefix}${String(lastSeq + 1).padStart(4, '0')}`;
}

function getCommissionPctForType(employee, productTypeId) {
  if (!employee || employee.commission_type === 'none') return 0;
  if (employee.commission_type === 'per_type') {
    try {
      const rules = JSON.parse(employee.commission_rules_json || '{}');
      if (rules[String(productTypeId)] !== undefined) {
        return Number(rules[String(productTypeId)] || 0);
      }
    } catch {
      return Number(employee.commission_pct || 0);
    }
  }
  return Number(employee.commission_pct || 0);
}

/**
 * Shared refund & carried-discount calculation.
 * Computes effective discount % from original MRP vs actual net_line_amount paid.
 */
function calculateReturnBreakdown(sale, saleItem, returnQty) {
  const itemQty = Math.max(1, Number(saleItem.qty || 1));
  const netLine = Number(saleItem.net_line_amount || saleItem.line_total || 0);
  const unitNetPaid = netLine / itemQty;
  const origUnitMrp = Number(saleItem.mrp || saleItem.unit_price || unitNetPaid);
  const origLineMrp = origUnitMrp * itemQty;
  const discountCarriedPct =
    origLineMrp > 0
      ? Math.max(0, round2(((origLineMrp - netLine) / origLineMrp) * 100))
      : 0;
  return {
    refundAmount: round2(unitNetPaid * returnQty),
    discountCarriedPct,
    originalMrp: round2(origUnitMrp),
    unitNetPaid: round2(unitNetPaid),
  };
}

function calculateReturnRefund(sale, saleItem, returnQty) {
  return calculateReturnBreakdown(sale, saleItem, returnQty).refundAmount;
}

function authorizeReturnAccess(db, req) {
  if (req.user.role === 'admin') return { authorized: true, isAdmin: true };
  const settings = getSettingsMap(db);
  if (settings.allow_staff_returns_with_admin_pin !== 'true') {
    return { authorized: false, error: 'Only admin can process returns' };
  }
  const adminPassword = req.body?.adminPassword || req.headers['x-admin-password'];
  if (!adminPassword) {
    return { authorized: false, error: 'Admin password is required for staff to process returns' };
  }
  const admins = db
    .prepare(`SELECT id, password_hash FROM users WHERE role = 'admin' AND is_active = 1`)
    .all();
  const matched = admins.some((a) => bcrypt.compareSync(String(adminPassword), a.password_hash));
  if (!matched) {
    return { authorized: false, error: 'Invalid admin password' };
  }
  return { authorized: true, isAdmin: true };
}

router.get('/', authenticate, (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  if (req.user.role !== 'admin' && settings.allow_staff_returns_with_admin_pin !== 'true') {
    return res.status(403).json({ error: 'Access denied' });
  }

  const showDeleted = req.user.role === 'admin' && req.query.deleted === '1';
  const rows = db
    .prepare(
      `SELECT sr.*,
              s.invoice_no,
              rs.invoice_no AS replacement_invoice_no,
              p.name AS product_name,
              pv.size, pv.colour, pv.barcode
       FROM sales_returns sr
       LEFT JOIN sales s ON s.id = sr.sale_id
       LEFT JOIN sales rs ON rs.id = sr.replacement_sale_id
       LEFT JOIN products p ON p.id = sr.product_id
       LEFT JOIN product_variants pv ON pv.id = sr.variant_id
       WHERE ${showDeleted ? 'sr.deleted_at IS NOT NULL' : 'sr.deleted_at IS NULL'}
       ORDER BY sr.id DESC LIMIT 300`
    )
    .all();

  res.json({ returns: rows });
});

router.post('/', authenticate, (req, res) => {
  const db = getDb();
  const authCheck = authorizeReturnAccess(db, req);
  if (!authCheck.authorized) {
    return res.status(403).json({ error: authCheck.error });
  }

  const b = req.body || {};
  const saleId = parseInt(b.sale_id, 10);
  const saleItemId = b.sale_item_id ? parseInt(b.sale_item_id, 10) : null;
  const variantId = b.variant_id ? parseInt(b.variant_id, 10) : null;
  const qty = parseInt(b.qty, 10);
  const returnType = b.return_type;
  const refundMethod = b.refund_method;
  const reason = String(b.reason || '').trim();
  const adminOverride = Boolean(b.admin_override) && req.user.role === 'admin';

  if (!Number.isInteger(saleId) || saleId <= 0) {
    return res.status(400).json({ error: 'Valid sale_id is required' });
  }
  if (!Number.isInteger(qty) || qty <= 0 || String(b.qty).includes('.')) {
    return res.status(400).json({ error: 'Return quantity must be a positive integer' });
  }
  if (!['usage', 'wastage'].includes(returnType)) {
    return res.status(400).json({ error: 'Return type must be usage or wastage' });
  }
  if (!['refund', 'exchange'].includes(refundMethod)) {
    return res.status(400).json({ error: 'Refund method must be refund or exchange' });
  }

  const sale = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
  if (!sale) {
    return res.status(404).json({ error: 'Original sale not found' });
  }

  let saleItem = null;
  if (saleItemId) {
    saleItem = db
      .prepare(`SELECT * FROM sale_items WHERE id = ? AND sale_id = ?`)
      .get(saleItemId, saleId);
  } else if (variantId) {
    saleItem = db
      .prepare(`SELECT * FROM sale_items WHERE sale_id = ? AND variant_id = ?`)
      .get(saleId, variantId);
  }
  if (!saleItem) {
    return res.status(404).json({ error: 'Sale item not found on this invoice' });
  }

  const productType = db
    .prepare(`SELECT * FROM product_types WHERE id = ?`)
    .get(saleItem.product_type_id);

  // Return policy enforcement
  if (!adminOverride) {
    if (productType.return_policy === 'no_return') {
      return res.status(400).json({
        error: `${productType.name} items are marked No Return (admin override required)`,
      });
    }
    if (productType.return_policy === 'exchange_only' && refundMethod === 'refund') {
      return res.status(400).json({
        error: `${productType.name} is Exchange Only — cash refund is not allowed`,
      });
    }

    // Return window check in days
    const windowDays = Number(productType.return_window_days ?? 3);
    const saleDate = new Date(String(sale.created_at).replace(' ', 'T'));
    const diffDays = (Date.now() - saleDate.getTime()) / (1000 * 60 * 60 * 24);
    if (diffDays > windowDays) {
      return res.status(400).json({
        error: `Return window of ${windowDays} days has expired for ${productType.name} (admin override required)`,
      });
    }
  }

  // Check remaining returnable quantity
  const prevReturned = db
    .prepare(`SELECT COALESCE(SUM(qty), 0) AS total FROM sales_returns WHERE sale_item_id = ?`)
    .get(saleItem.id).total;
  const maxReturnable = Number(saleItem.qty) - Number(prevReturned || 0);
  if (qty > maxReturnable) {
    return res.status(400).json({
      error: `Cannot return ${qty}. Maximum returnable quantity is ${maxReturnable}`,
    });
  }

  const custPhone = normalizePhone(b.customer_phone || sale.customer_phone);
  const custName = String(b.customer_name || sale.customer_name || 'Customer').trim();
  if (refundMethod === 'exchange' && !custPhone) {
    return res.status(400).json({ error: 'Customer phone is required for exchange credit' });
  }

  const { refundAmount, discountCarriedPct, originalMrp } = calculateReturnBreakdown(
    sale,
    saleItem,
    qty
  );

  // Proportional GST reversal for GST bills
  const ratio = Number(saleItem.qty) > 0 ? qty / Number(saleItem.qty) : 0;
  const gstReversed = sale.bill_type === 'gst' ? round2(Number(saleItem.gst_amount || 0) * ratio) : 0;
  const cgstReversed = sale.bill_type === 'gst' ? round2(Number(saleItem.cgst_amount || 0) * ratio) : 0;
  const sgstReversed = sale.bill_type === 'gst' ? round2(Number(saleItem.sgst_amount || 0) * ratio) : 0;
  const igstReversed = sale.bill_type === 'gst' ? round2(Number(saleItem.igst_amount || 0) * ratio) : 0;
  const taxableReversed = sale.bill_type === 'gst' ? round2(Number(saleItem.taxable_value || 0) * ratio) : 0;

  const settings = getSettingsMap(db);
  const perPieceEnabled = settings.unique_barcode_per_piece === 'true';

  const tx = db.transaction(() => {
    const returnNo = nextReturnNo(db);

    // Handle piece tracking if enabled
    let returnedPieceIds = [];
    if (perPieceEnabled) {
      let soldPieces = [];
      try {
        soldPieces = JSON.parse(saleItem.piece_ids_json || '[]');
      } catch {
        soldPieces = [];
      }
      if (soldPieces.length > 0) {
        const candidates = db
          .prepare(
            `SELECT id FROM product_pieces WHERE id IN (${soldPieces.map(() => '?').join(',')}) AND status = 'sold' LIMIT ?`
          )
          .all(...soldPieces, qty);
        returnedPieceIds = candidates.map((c) => c.id);
      }
    }

    // Commission calculation: legacy % claw-back only for sales prior to commission_new_rule_from
    const newRuleFrom = settings.commission_new_rule_from || new Date().toISOString().slice(0, 10);
    const saleDateYmd = String(sale.created_at || '').slice(0, 10);
    const isNewTargetRule = saleDateYmd >= newRuleFrom;

    let clawback = 0;
    let salesperson = null;
    if (!isNewTargetRule && sale.salesperson_id) {
      salesperson = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(sale.salesperson_id);
      if (salesperson) {
        const pct = getCommissionPctForType(salesperson, saleItem.product_type_id);
        if (pct > 0) {
          const postDiscountLineVal =
            Number(saleItem.qty) > 0
              ? (Number(saleItem.net_line_amount) / Number(saleItem.qty)) * qty
              : 0;
          clawback = round2((postDiscountLineVal * pct) / 100);
        }
      }
    }

    const retInfo = db
      .prepare(
        `INSERT INTO sales_returns (
          return_no, sale_id, sale_item_id, product_id, variant_id, qty,
          return_type, refund_method, refund_amount, discount_carried_pct, original_mrp, is_manual,
          customer_phone, customer_name,
          reason, piece_ids_json, commission_clawback,
          gst_reversed, cgst_reversed, sgst_reversed, igst_reversed, taxable_reversed,
          admin_override, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        returnNo,
        saleId,
        saleItem.id,
        saleItem.product_id,
        saleItem.variant_id,
        qty,
        returnType,
        refundMethod,
        refundAmount,
        discountCarriedPct,
        originalMrp,
        custPhone,
        custName,
        reason,
        JSON.stringify(returnedPieceIds),
        clawback,
        gstReversed,
        cgstReversed,
        sgstReversed,
        igstReversed,
        taxableReversed,
        adminOverride ? 1 : 0,
        req.user.id
      );

    const returnId = retInfo.lastInsertRowid;

    db.prepare(
      `INSERT INTO return_items (return_id, sale_item_id, product_id, variant_id, qty, unit_refund, line_refund, return_type, piece_ids_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      returnId,
      saleItem.id,
      saleItem.product_id,
      saleItem.variant_id,
      qty,
      round2(refundAmount / qty),
      refundAmount,
      returnType,
      JSON.stringify(returnedPieceIds)
    );

    // Exchange store credit upsert + audit ledger
    if (refundMethod === 'exchange' && custPhone) {
      db.prepare(
        `INSERT INTO customer_credits (phone, customer_name, balance, updated_at)
         VALUES (?, ?, ?, datetime('now', 'localtime'))
         ON CONFLICT(phone) DO UPDATE SET
           customer_name = CASE WHEN excluded.customer_name != '' THEN excluded.customer_name ELSE customer_credits.customer_name END,
           balance = round(customer_credits.balance + excluded.balance, 2),
           updated_at = datetime('now', 'localtime')`
      ).run(custPhone, custName, refundAmount);

      const newBal = db
        .prepare(`SELECT balance FROM customer_credits WHERE phone = ?`)
        .get(custPhone).balance;

      // Keep customers table synced
      const cust = db.prepare(`SELECT id FROM customers WHERE phone = ?`).get(custPhone);
      if (cust) {
        db.prepare(`UPDATE customers SET credit_balance = ? WHERE id = ?`).run(newBal, cust.id);
      } else {
        db.prepare(`INSERT INTO customers (name, phone, credit_balance) VALUES (?, ?, ?)`).run(
          custName,
          custPhone,
          newBal
        );
      }

      db.prepare(
        `INSERT INTO store_credit_ledger (phone, change_amount, balance_after, entry_type, reference_type, reference_id, note, created_by)
         VALUES (?, ?, ?, 'return_credit', 'sales_return', ?, ?, ?)`
      ).run(
        custPhone,
        refundAmount,
        newBal,
        returnId,
        `Return ${returnNo} against ${sale.invoice_no}`,
        req.user.id
      );
    }

    // Stock update (usage restores stock, wastage does not)
    const variant = db
      .prepare(`SELECT * FROM product_variants WHERE id = ?`)
      .get(saleItem.variant_id);
    if (returnType === 'usage') {
      const newStock = Number(variant.stock_qty) + qty;
      db.prepare(
        `UPDATE product_variants SET stock_qty = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
      ).run(newStock, variant.id);

      restoreAllocatedLots(db, saleItem.id, qty, { trackReturn: true });

      db.prepare(
        `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
         VALUES (?, ?, 'return_usage', ?, ?, ?, ?, 'sales_return', ?, ?)`
      ).run(
        saleItem.product_id,
        variant.id,
        qty,
        variant.stock_qty,
        newStock,
        `Usage return ${returnNo} (${sale.invoice_no})`,
        returnId,
        req.user.id
      );

      for (const pid of returnedPieceIds) {
        db.prepare(
          `UPDATE product_pieces SET status = 'in_stock', return_id = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
        ).run(returnId, pid);
      }
    } else {
      db.prepare(
        `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
         VALUES (?, ?, 'return_wastage', 0, ?, ?, ?, 'sales_return', ?, ?)`
      ).run(
        saleItem.product_id,
        variant.id,
        variant.stock_qty,
        variant.stock_qty,
        `Wastage return ${returnNo} (${sale.invoice_no})`,
        returnId,
        req.user.id
      );

      for (const pid of returnedPieceIds) {
        db.prepare(
          `UPDATE product_pieces SET status = 'wastage', return_id = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
        ).run(returnId, pid);
      }
    }

    // Commission handling: new target rule checks paid period adjustment; legacy uses claw-back
    if (isNewTargetRule) {
      handleReturnPeriodAdjustment(db, { sale, returnId, refundAmount });
    } else if (salesperson && clawback > 0) {
      const pct = getCommissionPctForType(salesperson, saleItem.product_type_id);
      db.prepare(
        `INSERT INTO employee_transactions (employee_id, sale_id, return_id, type, amount, description)
         VALUES (?, ?, ?, 'commission', ?, ?)`
      ).run(
        salesperson.id,
        saleId,
        returnId,
        -clawback,
        `Commission claw-back on return ${returnNo} (${sale.invoice_no})`
      );

      db.prepare(
        `INSERT INTO commissions (employee_id, sale_id, return_id, base_amount, commission_pct, commission_amount, entry_type)
         VALUES (?, ?, ?, ?, ?, ?, 'clawback')`
      ).run(salesperson.id, saleId, returnId, refundAmount, pct, -clawback);
    }

    return db
      .prepare(
        `SELECT sr.*, s.invoice_no FROM sales_returns sr JOIN sales s ON s.id = sr.sale_id WHERE sr.id = ?`
      )
      .get(returnId);
  });

  const createdReturn = tx();
  res.status(201).json({ salesReturn: createdReturn });
});

router.delete('/:id', authenticate, (req, res) => {
  const db = getDb();
  const authCheck = authorizeReturnAccess(db, req);
  if (!authCheck.authorized) {
    return res.status(403).json({ error: authCheck.error });
  }

  const returnId = parseInt(req.params.id, 10);
  const force = req.query.force === '1' || req.body?.force === true;

  const ret = db.prepare(`SELECT * FROM sales_returns WHERE id = ?`).get(returnId);
  if (!ret) {
    return res.status(404).json({ error: 'Return record not found' });
  }

  const tx = db.transaction(() => {
    // 1. Reverse exchange credit against sales_returns.customer_phone (NOT sales.customer_phone)
    if (ret.refund_method === 'exchange' && ret.customer_phone) {
      const creditRow = db
        .prepare(`SELECT balance FROM customer_credits WHERE phone = ?`)
        .get(ret.customer_phone);
      const currentBal = round2(creditRow ? creditRow.balance : 0);
      const revAmt = round2(ret.refund_amount);

      if (currentBal < revAmt && !force) {
        throw Object.assign(
          new Error(
            `Cannot delete return: customer ${ret.customer_phone} only has ₹${currentBal.toFixed(
              2
            )} credit left (needs ₹${revAmt.toFixed(2)}). Credit may already be spent.`
          ),
          { status: 400 }
        );
      }

      const deducted = round2(Math.min(currentBal, revAmt));
      const newBal = round2(Math.max(0, currentBal - revAmt));

      db.prepare(
        `UPDATE customer_credits SET balance = ?, updated_at = datetime('now', 'localtime') WHERE phone = ?`
      ).run(newBal, ret.customer_phone);

      db.prepare(`UPDATE customers SET credit_balance = ? WHERE phone = ?`).run(
        newBal,
        ret.customer_phone
      );

      db.prepare(
        `INSERT INTO store_credit_ledger (phone, change_amount, balance_after, entry_type, reference_type, reference_id, note, created_by)
         VALUES (?, ?, ?, 'return_deleted', 'sales_return', ?, ?, ?)`
      ).run(
        ret.customer_phone,
        -deducted,
        newBal,
        returnId,
        force && currentBal < revAmt
          ? `Return ${ret.return_no} force-deleted (shortfall ₹${round2(revAmt - currentBal).toFixed(2)})`
          : `Return ${ret.return_no} deleted`,
        req.user.id
      );
    }

    // 2. Reverse stock if usage return
    if (ret.return_type === 'usage' && ret.variant_id) {
      const variant = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(ret.variant_id);
      if (variant) {
        const newStock = Math.max(0, Number(variant.stock_qty) - Number(ret.qty));
        db.prepare(
          `UPDATE product_variants SET stock_qty = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`
        ).run(newStock, variant.id);

        if (ret.sale_item_id) {
          unrestoreAllocatedLots(db, ret.sale_item_id, ret.qty);
        }

        db.prepare(
          `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
           VALUES (?, ?, 'return_delete_reversal', ?, ?, ?, ?, 'sales_return', ?, ?)`
        ).run(
          ret.product_id,
          variant.id,
          -Number(ret.qty),
          variant.stock_qty,
          newStock,
          `Reversed deleted return ${ret.return_no}`,
          returnId,
          req.user.id
        );

        let pieceIds = [];
        try {
          pieceIds = JSON.parse(ret.piece_ids_json || '[]');
        } catch {
          pieceIds = [];
        }
        for (const pid of pieceIds) {
          db.prepare(
            `UPDATE product_pieces SET status = 'sold', return_id = NULL, updated_at = datetime('now', 'localtime') WHERE id = ?`
          ).run(pid);
        }
      }
    }

    // 3. Reverse commission claw-back / target period adjustment
    db.prepare(`DELETE FROM employee_transactions WHERE return_id = ?`).run(returnId);
    db.prepare(`DELETE FROM commissions WHERE return_id = ?`).run(returnId);
    db.prepare(`DELETE FROM commission_adjustments WHERE return_id = ?`).run(returnId);

    // 4. Delete return record
    db.prepare(`DELETE FROM sales_returns WHERE id = ?`).run(returnId);
  });

  tx();
  res.json({ message: 'Sales return deleted and stock/credit/commission reversed' });
});

router.get('/:id/slip-pdf', authenticate, async (req, res, next) => {
  try {
    const db = getDb();
    const settings = getSettingsMap(db);
    if (req.user.role !== 'admin' && settings.allow_staff_returns_with_admin_pin !== 'true') {
      return res.status(403).json({ error: 'Access denied' });
    }
    const returnId = parseInt(req.params.id, 10);
    const buf = await generateReturnSlipPDFBuffer(returnId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="return-${returnId}.pdf"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/send-whatsapp', authenticate, async (req, res) => {
  const db = getDb();
  const settings = getSettingsMap(db);
  if (req.user.role !== 'admin' && settings.allow_staff_returns_with_admin_pin !== 'true') {
    return res.status(403).json({ error: 'Access denied' });
  }
  const returnId = parseInt(req.params.id, 10);
  const phone = req.body?.phone || null;
  const result = await whatsappService.deliverReturnSlipNow(returnId, phone);
  if (!result.ok) {
    return res.status(400).json({ error: result.error || 'Failed to send return slip' });
  }
  res.json({ ok: true });
});

// Admin-only Manual Return when phone/sale is not found
router.post('/manual', authenticate, requireRole('admin'), (req, res) => {
  const b = req.body || {};
  const qty = parseInt(b.qty || 1, 10);
  const refundAmount = round2(Number(b.refund_amount || 0));
  const refundMethod = b.refund_method === 'refund' ? 'refund' : 'exchange';
  const returnType = b.return_type === 'wastage' ? 'wastage' : 'usage';
  const reason = String(b.reason || '').trim();
  const custPhone = normalizePhone(b.customer_phone);
  const custName = String(b.customer_name || 'Walk-in').trim();
  const variantId = b.variant_id ? parseInt(b.variant_id, 10) : null;

  if (!Number.isInteger(qty) || qty <= 0) {
    return res.status(400).json({ error: 'Quantity must be a positive integer' });
  }
  if (!Number.isFinite(refundAmount) || refundAmount <= 0) {
    return res.status(400).json({ error: 'Valid positive manual refund amount is required' });
  }
  if (!reason) {
    return res.status(400).json({ error: 'Reason is required for a manual return' });
  }
  if (refundMethod === 'exchange' && !custPhone) {
    return res.status(400).json({ error: 'Customer phone is required for exchange credit' });
  }

  const db = getDb();
  const created = db.transaction(() => {
    const returnNo = nextReturnNo(db);
    let variant = null;
    if (variantId) {
      variant = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(variantId);
      if (!variant) throw Object.assign(new Error('Selected product variant not found'), { status: 404 });
    }

    const retInfo = db
      .prepare(
        `INSERT INTO sales_returns (
          return_no, sale_id, sale_item_id, product_id, variant_id, qty,
          return_type, refund_method, refund_amount, discount_carried_pct, original_mrp, is_manual,
          customer_phone, customer_name, reason, admin_override, created_by
        ) VALUES (?, NULL, NULL, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?, 1, ?)`
      )
      .run(
        returnNo,
        variant ? variant.product_id : null,
        variant ? variant.id : null,
        qty,
        returnType,
        refundMethod,
        refundAmount,
        round2(refundAmount / qty),
        custPhone,
        custName,
        reason,
        req.user.id
      );

    const returnId = retInfo.lastInsertRowid;

    if (refundMethod === 'exchange' && custPhone) {
      db.prepare(
        `INSERT INTO customer_credits (phone, customer_name, balance, updated_at)
         VALUES (?, ?, ?, datetime('now', 'localtime'))
         ON CONFLICT(phone) DO UPDATE SET
           customer_name = CASE WHEN excluded.customer_name != '' THEN excluded.customer_name ELSE customer_credits.customer_name END,
           balance = round(customer_credits.balance + excluded.balance, 2),
           updated_at = datetime('now', 'localtime')`
      ).run(custPhone, custName, refundAmount);

      const newBal = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(custPhone).balance;
      const cust = db.prepare(`SELECT id FROM customers WHERE phone = ?`).get(custPhone);
      if (cust) {
        db.prepare(`UPDATE customers SET credit_balance = ? WHERE id = ?`).run(newBal, cust.id);
      } else {
        db.prepare(`INSERT INTO customers (name, phone, credit_balance) VALUES (?, ?, ?)`).run(custName, custPhone, newBal);
      }
      db.prepare(
        `INSERT INTO store_credit_ledger (phone, change_amount, balance_after, entry_type, reference_type, reference_id, note, created_by)
         VALUES (?, ?, ?, 'return_credit', 'sales_return', ?, ?, ?)`
      ).run(custPhone, refundAmount, newBal, returnId, `Manual return ${returnNo}: ${reason}`, req.user.id);
    }

    if (variant && returnType === 'usage') {
      const newStock = Number(variant.stock_qty) + qty;
      db.prepare(`UPDATE product_variants SET stock_qty = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`).run(
        newStock,
        variant.id
      );
      createOpeningOrManualLot(db, {
        productId: variant.product_id,
        variantId: variant.id,
        billType: getDefaultBillTypeSetting(db),
        qty,
        unitCost: Number(variant.cost_price || 0),
        isOpening: 1,
      });
      db.prepare(
        `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
         VALUES (?, ?, 'return_usage', ?, ?, ?, ?, 'sales_return', ?, ?)`
      ).run(variant.product_id, variant.id, qty, variant.stock_qty, newStock, `Manual return ${returnNo}`, returnId, req.user.id);
    }

    logAudit(db, {
      actor: req.user,
      action: 'manual_return_created',
      entityType: 'sales_return',
      entityId: returnId,
      details: { return_no: returnNo, customer_phone: custPhone, refund_amount: refundAmount, reason },
    });

    return db.prepare(`SELECT * FROM sales_returns WHERE id = ?`).get(returnId);
  })();

  res.status(201).json({ salesReturn: created });
});

module.exports = {
  router,
  calculateReturnRefund,
  calculateReturnBreakdown,
};
