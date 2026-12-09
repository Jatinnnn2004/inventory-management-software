const express = require('express');
const bcrypt = require('bcrypt');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { round2 } = require('../utils/gst');
const { logAudit } = require('../utils/audit');
const { unrestoreAllocatedLots, restoreAllocatedLots } = require('../utils/lots');
const { handleReturnPeriodAdjustment } = require('../utils/commission');

const router = express.Router();
router.use(authenticate, requireRole('admin'));

function verifyAdminPassword(db, password) {
  if (!password) {
    throw Object.assign(new Error('Admin password is required to perform this action'), { status: 403 });
  }
  const admins = db
    .prepare(`SELECT id, password_hash FROM users WHERE role = 'admin' AND is_active = 1 AND deleted_at IS NULL`)
    .all();
  const ok = admins.some((a) => bcrypt.compareSync(String(password), a.password_hash));
  if (!ok) {
    throw Object.assign(new Error('Invalid admin password'), { status: 403 });
  }
}

function normalizeIds(b) {
  if (Array.isArray(b.ids) && b.ids.length > 0) {
    return b.ids.map((x) => parseInt(x, 10)).filter((n) => Number.isInteger(n) && n > 0);
  }
  const single = parseInt(b.id, 10);
  return Number.isInteger(single) && single > 0 ? [single] : [];
}

function softDeleteReturnInsideTx(db, ret, reqUser, force = false) {
  if (ret.deleted_at) return;

  if (ret.refund_method === 'exchange' && ret.customer_phone) {
    const creditRow = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(ret.customer_phone);
    const currentBal = round2(creditRow ? creditRow.balance : 0);
    const revAmt = round2(ret.refund_amount);
    if (currentBal < revAmt && !force) {
      throw Object.assign(
        new Error(
          `Cannot delete return ${ret.return_no}: customer ${ret.customer_phone} has only ₹${currentBal.toFixed(
            2
          )} credit left (needs ₹${revAmt.toFixed(2)}). Confirm Force Delete to override.`
        ),
        { status: 400 }
      );
    }
    const deducted = round2(Math.min(currentBal, revAmt));
    const newBal = round2(Math.max(0, currentBal - revAmt));
    db.prepare(`UPDATE customer_credits SET balance = ?, updated_at = datetime('now', 'localtime') WHERE phone = ?`).run(
      newBal,
      ret.customer_phone
    );
    db.prepare(`UPDATE customers SET credit_balance = ? WHERE phone = ?`).run(newBal, ret.customer_phone);
    db.prepare(
      `INSERT INTO store_credit_ledger (phone, change_amount, balance_after, entry_type, reference_type, reference_id, note, created_by)
       VALUES (?, ?, ?, 'return_deleted', 'sales_return', ?, ?, ?)`
    ).run(ret.customer_phone, -deducted, newBal, ret.id, `Soft-deleted return ${ret.return_no}`, reqUser.id);
  }

  if (ret.return_type === 'usage' && ret.variant_id) {
    const variant = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(ret.variant_id);
    if (variant) {
      const newStock = Math.max(0, Number(variant.stock_qty) - Number(ret.qty));
      db.prepare(`UPDATE product_variants SET stock_qty = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`).run(
        newStock,
        variant.id
      );
      if (ret.sale_item_id) {
        unrestoreAllocatedLots(db, ret.sale_item_id, ret.qty);
      }
      db.prepare(
        `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
         VALUES (?, ?, 'return_delete_reversal', ?, ?, ?, ?, 'sales_return', ?, ?)`
      ).run(ret.product_id, variant.id, -Number(ret.qty), variant.stock_qty, newStock, `Soft-deleted return ${ret.return_no}`, ret.id, reqUser.id);
      let pieceIds = [];
      try {
        pieceIds = JSON.parse(ret.piece_ids_json || '[]');
      } catch {
        pieceIds = [];
      }
      for (const pid of pieceIds) {
        db.prepare(`UPDATE product_pieces SET status = 'sold', return_id = NULL WHERE id = ?`).run(pid);
      }
    }
  }

  db.prepare(`DELETE FROM employee_transactions WHERE return_id = ?`).run(ret.id);
  db.prepare(`DELETE FROM commissions WHERE return_id = ?`).run(ret.id);
  db.prepare(`DELETE FROM commission_adjustments WHERE return_id = ?`).run(ret.id);
  db.prepare(`UPDATE sales_returns SET deleted_at = datetime('now', 'localtime'), deleted_by = ? WHERE id = ?`).run(
    reqUser.id,
    ret.id
  );
}

function softDeleteOne(db, { entityType, id, reqUser, force }) {
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

  if (entityType === 'product') {
    const prod = db.prepare(`SELECT * FROM products WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!prod) return null;
    const hasSales = db.prepare(`SELECT 1 FROM sale_items WHERE product_id = ? LIMIT 1`).get(id);
    const hasPurchases = db.prepare(`SELECT 1 FROM purchase_items WHERE product_id = ? LIMIT 1`).get(id);
    db.prepare(`UPDATE products SET is_active = 0, deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);
    db.prepare(`UPDATE product_variants SET is_active = 0, deleted_at = ?, deleted_by = ? WHERE product_id = ? AND deleted_at IS NULL`).run(
      now,
      reqUser.id,
      id
    );
    db.prepare(`UPDATE stock_lots SET deleted_at = ?, deleted_by = ? WHERE product_id = ? AND deleted_at IS NULL`).run(
      now,
      reqUser.id,
      id
    );
    return { id, archived: Boolean(hasSales || hasPurchases), name: prod.name };
  }

  if (entityType === 'variant') {
    const v = db.prepare(`SELECT * FROM product_variants WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!v) return null;
    const hasSales = db.prepare(`SELECT 1 FROM sale_items WHERE variant_id = ? LIMIT 1`).get(id);
    const hasPurchases = db.prepare(`SELECT 1 FROM purchase_items WHERE variant_id = ? LIMIT 1`).get(id);
    db.prepare(`UPDATE product_variants SET is_active = 0, deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);
    db.prepare(`UPDATE stock_lots SET deleted_at = ?, deleted_by = ? WHERE variant_id = ? AND deleted_at IS NULL`).run(now, reqUser.id, id);
    return { id, archived: Boolean(hasSales || hasPurchases), barcode: v.barcode };
  }

  if (entityType === 'purchase') {
    const pur = db.prepare(`SELECT * FROM purchases WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!pur) return null;
    const lots = db.prepare(`SELECT * FROM stock_lots WHERE purchase_id = ? AND deleted_at IS NULL`).all(id);
    const soldAny = lots.some((l) => Number(l.qty_remaining) < Number(l.qty_in));
    if (soldAny && !force) {
      throw Object.assign(
        new Error(
          `Cannot delete purchase ${pur.purchase_no}: part of this purchase's stock has already been sold. Enable Force Delete to proceed.`
        ),
        { status: 400 }
      );
    }

    for (const lot of lots) {
      const rem = Number(lot.qty_remaining || 0);
      if (rem > 0) {
        const v = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(lot.variant_id);
        if (v) {
          const newStock = Math.max(0, Number(v.stock_qty) - rem);
          db.prepare(`UPDATE product_variants SET stock_qty = ? WHERE id = ?`).run(newStock, v.id);
          db.prepare(
            `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
             VALUES (?, ?, 'adjustment', ?, ?, ?, ?, 'purchase', ?, ?)`
          ).run(v.product_id, v.id, -rem, v.stock_qty, newStock, `Deleted purchase ${pur.purchase_no}`, id, reqUser.id);
        }
      }
      db.prepare(`UPDATE stock_lots SET deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, lot.id);
    }
    db.prepare(`UPDATE purchases SET deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);
    return { id, purchase_no: pur.purchase_no, forced: soldAny };
  }

  if (entityType === 'sale') {
    const sale = db.prepare(`SELECT * FROM sales WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!sale) return null;

    // 1. Reverse any active returns linked to this sale
    const activeReturns = db
      .prepare(`SELECT * FROM sales_returns WHERE sale_id = ? AND deleted_at IS NULL`)
      .all(id);
    for (const r of activeReturns) {
      softDeleteReturnInsideTx(db, r, reqUser, force);
    }

    // 2. Restore stock to exact lots from sale_item_lots & product_variants
    const saleItems = db.prepare(`SELECT * FROM sale_items WHERE sale_id = ?`).all(id);
    for (const si of saleItems) {
      const allocs = db.prepare(`SELECT * FROM sale_item_lots WHERE sale_item_id = ?`).all(si.id);
      for (const al of allocs) {
        db.prepare(`UPDATE stock_lots SET qty_remaining = qty_remaining + ? WHERE id = ?`).run(
          Number(al.qty_allocated || 0),
          al.lot_id
        );
      }
      const v = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(si.variant_id);
      if (v) {
        const newStock = Number(v.stock_qty) + Number(si.qty);
        db.prepare(`UPDATE product_variants SET stock_qty = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`).run(
          newStock,
          v.id
        );
        db.prepare(
          `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
           VALUES (?, ?, 'sale_delete_restore', ?, ?, ?, ?, 'sale', ?, ?)`
        ).run(si.product_id, v.id, si.qty, v.stock_qty, newStock, `Deleted sale ${sale.invoice_no}`, id, reqUser.id);
      }
      let pieceIds = [];
      try {
        pieceIds = JSON.parse(si.piece_ids_json || '[]');
      } catch {
        pieceIds = [];
      }
      for (const pid of pieceIds) {
        db.prepare(`UPDATE product_pieces SET status = 'in_stock', sale_id = NULL WHERE id = ?`).run(pid);
      }
    }

    // 3. Reverse store credit consumed by this sale (restore credit to customer)
    if (Number(sale.exchange_credit_used || 0) > 0 && sale.customer_phone) {
      const creditUsed = round2(sale.exchange_credit_used);
      const cRow = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(sale.customer_phone);
      const curBal = round2(cRow ? cRow.balance : 0);
      const newBal = round2(curBal + creditUsed);
      db.prepare(
        `INSERT INTO customer_credits (phone, customer_name, balance, updated_at)
         VALUES (?, ?, ?, datetime('now', 'localtime'))
         ON CONFLICT(phone) DO UPDATE SET balance = excluded.balance, updated_at = datetime('now', 'localtime')`
      ).run(sale.customer_phone, sale.customer_name || '', newBal);
      db.prepare(`UPDATE customers SET credit_balance = ? WHERE phone = ?`).run(newBal, sale.customer_phone);
      db.prepare(
        `INSERT INTO store_credit_ledger (phone, change_amount, balance_after, entry_type, reference_type, reference_id, note, created_by)
         VALUES (?, ?, ?, 'manual_adjust', 'sale', ?, ?, ?)`
      ).run(sale.customer_phone, creditUsed, newBal, id, `Restored credit from deleted ${sale.invoice_no}`, reqUser.id);
    }

    // 4. Update customer stats
    if (sale.customer_id) {
      db.prepare(
        `UPDATE customers SET total_spent = MAX(0, total_spent - ?), visit_count = MAX(0, visit_count - 1) WHERE id = ?`
      ).run(Number(sale.net_paid || 0), sale.customer_id);
    }

    // 5. Clear legacy commission rows & mark deleted (target-based commission recalculates dynamically!)
    db.prepare(`DELETE FROM commissions WHERE sale_id = ?`).run(id);
    db.prepare(`DELETE FROM employee_transactions WHERE sale_id = ?`).run(id);
    db.prepare(`UPDATE sales SET deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);

    // If sale fell in a Paid target-commission period, record negative adjustment if targets dropped
    handleReturnPeriodAdjustment(db, { sale, returnId: null, refundAmount: Number(sale.grand_total || 0) });

    return { id, invoice_no: sale.invoice_no, bill_type: sale.bill_type };
  }

  if (entityType === 'sales_return') {
    const ret = db.prepare(`SELECT * FROM sales_returns WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!ret) return null;
    softDeleteReturnInsideTx(db, ret, reqUser, force);
    return { id, return_no: ret.return_no };
  }

  if (entityType === 'customer') {
    const cust = db.prepare(`SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!cust) return null;
    const creditRow = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(cust.phone);
    const bal = round2(creditRow ? creditRow.balance : cust.credit_balance || 0);
    if (bal > 0 && !force) {
      throw Object.assign(
        new Error(`Customer ${cust.name} still has ₹${bal.toFixed(2)} store credit. Enable Force Delete to confirm.`),
        { status: 400 }
      );
    }
    db.prepare(`UPDATE customers SET deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);
    return { id, name: cust.name };
  }

  if (entityType === 'employee') {
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!emp) return null;
    db.prepare(`UPDATE employees SET is_active = 0, deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);
    return { id, name: emp.name };
  }

  if (entityType === 'attendance') {
    const att = db.prepare(`SELECT * FROM employee_attendance WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!att) return null;
    db.prepare(`UPDATE employee_attendance SET deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);
    return { id };
  }

  if (entityType === 'user') {
    const target = db.prepare(`SELECT * FROM users WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!target) return null;
    if (target.id === reqUser.id) {
      throw Object.assign(new Error('Cannot delete your own logged-in account'), { status: 400 });
    }
    if (target.role === 'admin') {
      const otherAdmins = db
        .prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND is_active = 1 AND deleted_at IS NULL AND id != ?`)
        .get(target.id).c;
      if (otherAdmins <= 0) {
        throw Object.assign(new Error('Cannot delete the last active admin account'), { status: 400 });
      }
    }
    db.prepare(
      `UPDATE users SET is_active = 0, deleted_at = ?, deleted_by = ?, token_version = token_version + 1 WHERE id = ?`
    ).run(now, reqUser.id, id);
    return { id, username: target.username };
  }

  if (entityType === 'supplier') {
    const sup = db.prepare(`SELECT * FROM suppliers WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!sup) return null;
    db.prepare(`UPDATE suppliers SET deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);
    return { id, name: sup.name };
  }

  if (entityType === 'product_type') {
    const pt = db.prepare(`SELECT * FROM product_types WHERE id = ? AND deleted_at IS NULL`).get(id);
    if (!pt) return null;
    db.prepare(`UPDATE product_types SET is_active = 0, deleted_at = ?, deleted_by = ? WHERE id = ?`).run(now, reqUser.id, id);
    return { id, name: pt.name };
  }

  throw Object.assign(new Error(`Unsupported entityType: ${entityType}`), { status: 400 });
}

function restoreOne(db, { entityType, id, reqUser }) {
  if (entityType === 'product') {
    const prod = db.prepare(`SELECT * FROM products WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!prod) return null;
    db.prepare(`UPDATE products SET is_active = 1, deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    db.prepare(`UPDATE product_variants SET is_active = 1, deleted_at = NULL, deleted_by = NULL WHERE product_id = ?`).run(id);
    db.prepare(`UPDATE stock_lots SET deleted_at = NULL, deleted_by = NULL WHERE product_id = ?`).run(id);
    return { id, name: prod.name };
  }

  if (entityType === 'variant') {
    const v = db.prepare(`SELECT * FROM product_variants WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!v) return null;
    db.prepare(`UPDATE product_variants SET is_active = 1, deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    db.prepare(`UPDATE stock_lots SET deleted_at = NULL, deleted_by = NULL WHERE variant_id = ?`).run(id);
    return { id, barcode: v.barcode };
  }

  if (entityType === 'purchase') {
    const pur = db.prepare(`SELECT * FROM purchases WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!pur) return null;
    const lots = db.prepare(`SELECT * FROM stock_lots WHERE purchase_id = ?`).all(id);
    for (const lot of lots) {
      db.prepare(`UPDATE stock_lots SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(lot.id);
      const rem = Number(lot.qty_remaining || 0);
      if (rem > 0) {
        const v = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(lot.variant_id);
        if (v) {
          const newStock = Number(v.stock_qty) + rem;
          db.prepare(`UPDATE product_variants SET stock_qty = ? WHERE id = ?`).run(newStock, v.id);
          db.prepare(
            `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
             VALUES (?, ?, 'adjustment', ?, ?, ?, ?, 'purchase', ?, ?)`
          ).run(v.product_id, v.id, rem, v.stock_qty, newStock, `Restored purchase ${pur.purchase_no}`, id, reqUser.id);
        }
      }
    }
    db.prepare(`UPDATE purchases SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id, purchase_no: pur.purchase_no };
  }

  if (entityType === 'sale') {
    const sale = db.prepare(`SELECT * FROM sales WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!sale) return null;
    const saleItems = db.prepare(`SELECT * FROM sale_items WHERE sale_id = ?`).all(id);
    for (const si of saleItems) {
      const allocs = db.prepare(`SELECT * FROM sale_item_lots WHERE sale_item_id = ?`).all(si.id);
      for (const al of allocs) {
        const lot = db.prepare(`SELECT qty_remaining FROM stock_lots WHERE id = ?`).get(al.lot_id);
        if (!lot || Number(lot.qty_remaining) < Number(al.qty_allocated)) {
          throw Object.assign(new Error(`Cannot restore ${sale.invoice_no}: lot stock no longer available`), { status: 400 });
        }
        db.prepare(`UPDATE stock_lots SET qty_remaining = qty_remaining - ? WHERE id = ?`).run(
          Number(al.qty_allocated),
          al.lot_id
        );
      }
      const v = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(si.variant_id);
      if (v) {
        const newStock = Number(v.stock_qty) - Number(si.qty);
        if (newStock < 0) {
          throw Object.assign(new Error(`Cannot restore ${sale.invoice_no}: insufficient stock for ${si.product_name}`), { status: 400 });
        }
        db.prepare(`UPDATE product_variants SET stock_qty = ?, updated_at = datetime('now', 'localtime') WHERE id = ?`).run(
          newStock,
          v.id
        );
        db.prepare(
          `INSERT INTO stock_movements (product_id, variant_id, movement_type, qty_change, stock_before, stock_after, reason, reference_type, reference_id, created_by)
           VALUES (?, ?, 'sale', ?, ?, ?, ?, 'sale', ?, ?)`
        ).run(si.product_id, v.id, -Number(si.qty), v.stock_qty, newStock, `Restored sale ${sale.invoice_no}`, id, reqUser.id);
      }
      let pieceIds = [];
      try {
        pieceIds = JSON.parse(si.piece_ids_json || '[]');
      } catch {
        pieceIds = [];
      }
      for (const pid of pieceIds) {
        db.prepare(`UPDATE product_pieces SET status = 'sold', sale_id = ? WHERE id = ?`).run(id, pid);
      }
    }

    if (Number(sale.exchange_credit_used || 0) > 0 && sale.customer_phone) {
      const creditUsed = round2(sale.exchange_credit_used);
      const cRow = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(sale.customer_phone);
      const curBal = round2(cRow ? cRow.balance : 0);
      const newBal = round2(Math.max(0, curBal - creditUsed));
      db.prepare(`UPDATE customer_credits SET balance = ?, updated_at = datetime('now', 'localtime') WHERE phone = ?`).run(
        newBal,
        sale.customer_phone
      );
      db.prepare(`UPDATE customers SET credit_balance = ? WHERE phone = ?`).run(newBal, sale.customer_phone);
      db.prepare(
        `INSERT INTO store_credit_ledger (phone, change_amount, balance_after, entry_type, reference_type, reference_id, note, created_by)
         VALUES (?, ?, ?, 'sale_used', 'sale', ?, ?, ?)`
      ).run(sale.customer_phone, -creditUsed, newBal, id, `Re-applied credit on restored ${sale.invoice_no}`, reqUser.id);
    }

    if (sale.customer_id) {
      db.prepare(`UPDATE customers SET total_spent = total_spent + ?, visit_count = visit_count + 1 WHERE id = ?`).run(
        Number(sale.net_paid || 0),
        sale.customer_id
      );
    }

    db.prepare(`UPDATE sales SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id, invoice_no: sale.invoice_no };
  }

  if (entityType === 'sales_return') {
    const ret = db.prepare(`SELECT * FROM sales_returns WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!ret) return null;
    if (ret.return_type === 'usage' && ret.variant_id) {
      const v = db.prepare(`SELECT * FROM product_variants WHERE id = ?`).get(ret.variant_id);
      if (v) {
        const newStock = Number(v.stock_qty) + Number(ret.qty);
        db.prepare(`UPDATE product_variants SET stock_qty = ? WHERE id = ?`).run(newStock, v.id);
        if (ret.sale_item_id) restoreAllocatedLots(db, ret.sale_item_id, ret.qty, { trackReturn: true });
      }
    }
    if (ret.refund_method === 'exchange' && ret.customer_phone) {
      const cRow = db.prepare(`SELECT balance FROM customer_credits WHERE phone = ?`).get(ret.customer_phone);
      const newBal = round2(Number(cRow?.balance || 0) + Number(ret.refund_amount || 0));
      db.prepare(`UPDATE customer_credits SET balance = ? WHERE phone = ?`).run(newBal, ret.customer_phone);
      db.prepare(`UPDATE customers SET credit_balance = ? WHERE phone = ?`).run(newBal, ret.customer_phone);
    }
    db.prepare(`UPDATE sales_returns SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id, return_no: ret.return_no };
  }

  if (entityType === 'customer') {
    const c = db.prepare(`SELECT * FROM customers WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!c) return null;
    db.prepare(`UPDATE customers SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id, name: c.name };
  }

  if (entityType === 'employee') {
    const e = db.prepare(`SELECT * FROM employees WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!e) return null;
    db.prepare(`UPDATE employees SET is_active = 1, deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id, name: e.name };
  }

  if (entityType === 'attendance') {
    const a = db.prepare(`SELECT * FROM employee_attendance WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!a) return null;
    db.prepare(`UPDATE employee_attendance SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id };
  }

  if (entityType === 'user') {
    const u = db.prepare(`SELECT * FROM users WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!u) return null;
    db.prepare(`UPDATE users SET is_active = 1, deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id, username: u.username };
  }

  if (entityType === 'supplier') {
    const s = db.prepare(`SELECT * FROM suppliers WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!s) return null;
    db.prepare(`UPDATE suppliers SET deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id, name: s.name };
  }

  if (entityType === 'product_type') {
    const pt = db.prepare(`SELECT * FROM product_types WHERE id = ? AND deleted_at IS NOT NULL`).get(id);
    if (!pt) return null;
    db.prepare(`UPDATE product_types SET is_active = 1, deleted_at = NULL, deleted_by = NULL WHERE id = ?`).run(id);
    return { id, name: pt.name };
  }

  throw Object.assign(new Error(`Unsupported entityType: ${entityType}`), { status: 400 });
}

function purgeOne(db, { entityType, id }) {
  if (entityType === 'product') {
    const hasSales = db.prepare(`SELECT 1 FROM sale_items WHERE product_id = ? LIMIT 1`).get(id);
    const hasPurchases = db.prepare(`SELECT 1 FROM purchase_items WHERE product_id = ? LIMIT 1`).get(id);
    if (hasSales || hasPurchases) {
      throw Object.assign(new Error('Product has sales/purchase history and stays archived; cannot purge permanently'), { status: 400 });
    }
    db.prepare(`DELETE FROM stock_lots WHERE product_id = ?`).run(id);
    db.prepare(`DELETE FROM stock_movements WHERE product_id = ?`).run(id);
    db.prepare(`DELETE FROM product_variants WHERE product_id = ?`).run(id);
    db.prepare(`DELETE FROM products WHERE id = ?`).run(id);
    return { id };
  }
  if (entityType === 'variant') {
    const hasSales = db.prepare(`SELECT 1 FROM sale_items WHERE variant_id = ? LIMIT 1`).get(id);
    const hasPurchases = db.prepare(`SELECT 1 FROM purchase_items WHERE variant_id = ? LIMIT 1`).get(id);
    if (hasSales || hasPurchases) {
      throw Object.assign(new Error('Variant has sales/purchase history and stays archived; cannot purge permanently'), { status: 400 });
    }
    db.prepare(`DELETE FROM stock_lots WHERE variant_id = ?`).run(id);
    db.prepare(`DELETE FROM stock_movements WHERE variant_id = ?`).run(id);
    db.prepare(`DELETE FROM product_variants WHERE id = ?`).run(id);
    return { id };
  }
  if (entityType === 'purchase') {
    const hasAlloc = db
      .prepare(`SELECT 1 FROM sale_item_lots sil JOIN stock_lots sl ON sl.id = sil.lot_id WHERE sl.purchase_id = ? LIMIT 1`)
      .get(id);
    if (hasAlloc) {
      throw Object.assign(new Error('Cannot permanently purge purchase with linked sale allocations'), { status: 400 });
    }
    db.prepare(`DELETE FROM stock_lots WHERE purchase_id = ?`).run(id);
    db.prepare(`DELETE FROM purchases WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  if (entityType === 'sale') {
    db.prepare(`DELETE FROM sales_returns WHERE sale_id = ?`).run(id);
    db.prepare(`DELETE FROM sale_item_lots WHERE sale_id = ?`).run(id);
    db.prepare(`DELETE FROM sales WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  if (entityType === 'sales_return') {
    db.prepare(`DELETE FROM sales_returns WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  if (entityType === 'customer') {
    db.prepare(`UPDATE sales SET customer_id = NULL WHERE customer_id = ?`).run(id);
    db.prepare(`DELETE FROM customers WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  if (entityType === 'employee') {
    const hasSales = db.prepare(`SELECT 1 FROM sales WHERE salesperson_id = ? LIMIT 1`).get(id);
    if (hasSales) {
      throw Object.assign(new Error('Employee has sales history and remains deactivated; cannot permanently purge'), { status: 400 });
    }
    db.prepare(`DELETE FROM employee_attendance WHERE employee_id = ?`).run(id);
    db.prepare(`DELETE FROM commission_periods WHERE employee_id = ?`).run(id);
    db.prepare(`DELETE FROM employees WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  if (entityType === 'attendance') {
    db.prepare(`DELETE FROM employee_attendance WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  if (entityType === 'user') {
    db.prepare(`DELETE FROM users WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  if (entityType === 'supplier') {
    db.prepare(`UPDATE purchases SET supplier_id = NULL WHERE supplier_id = ?`).run(id);
    db.prepare(`DELETE FROM suppliers WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  if (entityType === 'product_type') {
    const hasProd = db.prepare(`SELECT 1 FROM products WHERE product_type_id = ? LIMIT 1`).get(id);
    if (hasProd) {
      throw Object.assign(new Error('Cannot purge product type still referenced by products'), { status: 400 });
    }
    db.prepare(`DELETE FROM product_types WHERE id = ? AND deleted_at IS NOT NULL`).run(id);
    return { id };
  }
  throw Object.assign(new Error(`Unsupported entityType: ${entityType}`), { status: 400 });
}

router.post('/delete', (req, res) => {
  const b = req.body || {};
  const entityType = String(b.entityType || '').trim();
  const ids = normalizeIds(b);
  const force = Boolean(b.force);

  if (!entityType || ids.length === 0) {
    return res.status(400).json({ error: 'entityType and id(s) are required' });
  }

  const db = getDb();
  verifyAdminPassword(db, b.adminPassword || req.headers['x-admin-password']);

  const affected = db.transaction(() => {
    const results = [];
    for (const id of ids) {
      const r = softDeleteOne(db, { entityType, id, reqUser: req.user, force });
      if (r) {
        results.push(r);
        logAudit(db, {
          actor: req.user,
          action: 'soft_delete',
          entityType,
          entityId: id,
          details: r,
        });
      }
    }
    return results;
  })();

  res.json({ deletedCount: affected.length, results: affected });
});

router.post('/restore', (req, res) => {
  const b = req.body || {};
  const entityType = String(b.entityType || '').trim();
  const ids = normalizeIds(b);

  if (!entityType || ids.length === 0) {
    return res.status(400).json({ error: 'entityType and id(s) are required' });
  }

  const db = getDb();
  const restored = db.transaction(() => {
    const results = [];
    for (const id of ids) {
      const r = restoreOne(db, { entityType, id, reqUser: req.user });
      if (r) {
        results.push(r);
        logAudit(db, {
          actor: req.user,
          action: 'restore',
          entityType,
          entityId: id,
          details: r,
        });
      }
    }
    return results;
  })();

  res.json({ restoredCount: restored.length, results: restored });
});

router.post('/purge', (req, res) => {
  const b = req.body || {};
  const entityType = String(b.entityType || '').trim();
  const ids = normalizeIds(b);

  if (!entityType || ids.length === 0) {
    return res.status(400).json({ error: 'entityType and id(s) are required' });
  }

  const db = getDb();
  verifyAdminPassword(db, b.adminPassword || req.headers['x-admin-password']);

  const purged = db.transaction(() => {
    const results = [];
    for (const id of ids) {
      const r = purgeOne(db, { entityType, id });
      results.push(r);
      logAudit(db, {
        actor: req.user,
        action: 'permanent_delete',
        entityType,
        entityId: id,
        details: r,
      });
    }
    return results;
  })();

  res.json({ purgedCount: purged.length, results: purged });
});

router.get('/audit-logs', (req, res) => {
  const db = getDb();
  const logs = db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 250`).all();
  res.json({ logs });
});

module.exports = router;
