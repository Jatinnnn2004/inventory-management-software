const { round2 } = require('./gst');
const { getSettingsMap } = require('../routes/settings');

function getPeriodKey(dateInput, periodType = 'monthly') {
  const raw = String(dateInput || '').slice(0, 10);
  const d = raw ? new Date(`${raw}T12:00:00`) : new Date();
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().slice(0, 7);
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');

  if (periodType === 'daily') {
    return `${yyyy}-${mm}-${dd}`;
  }
  if (periodType === 'weekly') {
    // ISO week calculation
    const target = new Date(Date.UTC(yyyy, d.getMonth(), d.getDate()));
    const dayNum = target.getUTCDay() || 7;
    target.setUTCDate(target.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((target - yearStart) / 86400000 + 1) / 7);
    return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }
  return `${yyyy}-${mm}`;
}

function getCommissionConfig(db) {
  const settings = getSettingsMap(db);
  return {
    targetAmount: Math.max(1, Number(settings.commission_target_amount || 5000)),
    targetReward: Math.max(0, Number(settings.commission_target_reward || 100)),
    periodType: ['daily', 'weekly', 'monthly'].includes(settings.commission_period)
      ? settings.commission_period
      : 'monthly',
    includeEstimated: settings.commission_include_estimated !== 'false',
    newRuleFrom: settings.commission_new_rule_from || new Date().toISOString().slice(0, 10),
  };
}

function getEmployeeRule(emp, globalCfg) {
  if (!emp || emp.commission_type === 'none') {
    return { eligible: false, targetAmount: globalCfg.targetAmount, targetReward: 0 };
  }
  const targetAmount =
    emp.target_amount_override !== null &&
    emp.target_amount_override !== undefined &&
    Number(emp.target_amount_override) > 0
      ? Number(emp.target_amount_override)
      : globalCfg.targetAmount;
  const targetReward =
    emp.target_reward_override !== null &&
    emp.target_reward_override !== undefined &&
    Number(emp.target_reward_override) >= 0
      ? Number(emp.target_reward_override)
      : globalCfg.targetReward;
  return { eligible: true, targetAmount, targetReward };
}

function computePeriodStats({ netSales, targetAmount, targetReward, adjustments = 0, eligible = true }) {
  if (!eligible) {
    return {
      net_sales: round2(netSales),
      targets_reached: 0,
      commission_earned: 0,
      adjustments: round2(adjustments),
      net_payable: round2(adjustments),
      amount_to_next_target: 0,
      progress_text: 'No commission rule',
    };
  }
  const safeNet = Math.max(0, round2(netSales));
  const targetsReached = Math.floor(safeNet / targetAmount);
  const commissionEarned = round2(targetsReached * targetReward);
  const netPayable = round2(commissionEarned + adjustments);
  const intoCurrentTarget = safeNet - targetsReached * targetAmount;
  const amountToNext = round2(
    netSales < 0 ? targetAmount + Math.abs(netSales) : targetAmount - intoCurrentTarget
  );
  const progressText = `Rs ${amountToNext.toFixed(0)} more to reach the next Rs ${targetReward}`;
  return {
    net_sales: round2(netSales),
    targets_reached: targetsReached,
    commission_earned: commissionEarned,
    adjustments: round2(adjustments),
    net_payable: netPayable,
    amount_to_next_target: amountToNext,
    progress_text: progressText,
  };
}

/**
 * Computes all target-based period rows across an optional date window and employee filter.
 */
function buildTargetCommissionReport(db, { from, to, employeeId, periodTypeOverride } = {}) {
  const cfg = getCommissionConfig(db);
  const periodType = ['daily', 'weekly', 'monthly'].includes(periodTypeOverride)
    ? periodTypeOverride
    : cfg.periodType;
  const effectiveFrom = from && from > cfg.newRuleFrom ? from : cfg.newRuleFrom;

  let empSql = `SELECT * FROM employees WHERE deleted_at IS NULL`;
  const empParams = [];
  if (employeeId) {
    empSql += ` AND id = ?`;
    empParams.push(parseInt(employeeId, 10));
  }
  empSql += ` ORDER BY id ASC`;
  const employees = db.prepare(empSql).all(...empParams);

  const currentPeriodKey = getPeriodKey(new Date().toISOString().slice(0, 10), periodType);
  const report = [];

  for (const emp of employees) {
    const rule = getEmployeeRule(emp, cfg);

    let sSql = `
      SELECT id, grand_total, bill_type, created_at
      FROM sales
      WHERE salesperson_id = ?
        AND deleted_at IS NULL
        AND date(created_at) >= date(?)
    `;
    const sParams = [emp.id, effectiveFrom];
    if (to) {
      sSql += ` AND date(created_at) <= date(?)`;
      sParams.push(to);
    }
    if (!cfg.includeEstimated) {
      sSql += ` AND bill_type = 'gst'`;
    }
    const sales = db.prepare(sSql).all(...sParams);

    // Returns linked to this employee's qualifying sales (grouped by ORIGINAL sale date period!)
    let rSql = `
      SELECT sr.id, sr.refund_amount, sr.sale_id, s.created_at AS orig_sale_created_at, s.bill_type
      FROM sales_returns sr
      JOIN sales s ON s.id = sr.sale_id
      WHERE s.salesperson_id = ?
        AND sr.deleted_at IS NULL
        AND s.deleted_at IS NULL
        AND date(s.created_at) >= date(?)
    `;
    const rParams = [emp.id, effectiveFrom];
    if (to) {
      rSql += ` AND date(s.created_at) <= date(?)`;
      rParams.push(to);
    }
    if (!cfg.includeEstimated) {
      rSql += ` AND s.bill_type = 'gst'`;
    }
    const returns = db.prepare(rSql).all(...rParams);

    const adjRows = db
      .prepare(
        `SELECT applied_period_key, COALESCE(SUM(amount), 0) AS adj_total
         FROM commission_adjustments
         WHERE employee_id = ?
         GROUP BY applied_period_key`
      )
      .all(emp.id);
    const adjByPeriod = new Map(adjRows.map((a) => [a.applied_period_key, round2(a.adj_total)]));

    const paidRows = db
      .prepare(
        `SELECT * FROM commission_periods WHERE employee_id = ? AND period_type = ?`
      )
      .all(emp.id, periodType);
    const paidByPeriod = new Map(paidRows.map((p) => [p.period_key, p]));

    const periodKeys = new Set([currentPeriodKey]);
    for (const s of sales) periodKeys.add(getPeriodKey(s.created_at, periodType));
    for (const p of paidRows) periodKeys.add(p.period_key);
    for (const k of adjByPeriod.keys()) periodKeys.add(k);

    const sortedKeys = Array.from(periodKeys).sort().reverse();
    for (const pk of sortedKeys) {
      const paidSnapshot = paidByPeriod.get(pk);
      const periodSales = sales.filter((s) => getPeriodKey(s.created_at, periodType) === pk);
      const periodReturns = returns.filter((r) => getPeriodKey(r.orig_sale_created_at, periodType) === pk);

      const grossSales = round2(periodSales.reduce((sum, s) => sum + Number(s.grand_total || 0), 0));
      const returnsTotal = round2(periodReturns.reduce((sum, r) => sum + Number(r.refund_amount || 0), 0));
      const adjAmt = round2(adjByPeriod.get(pk) || 0);

      if (paidSnapshot && paidSnapshot.status === 'paid') {
        const netPayable = round2(Number(paidSnapshot.commission_earned || 0) + adjAmt);
        const liveStats = computePeriodStats({
          netSales: paidSnapshot.net_sales,
          targetAmount: rule.targetAmount,
          targetReward: rule.targetReward,
          adjustments: adjAmt,
          eligible: rule.eligible,
        });
        report.push({
          employee_id: emp.id,
          name: emp.name,
          role_title: emp.role_title,
          period_key: pk,
          period_type: periodType,
          target_amount: rule.targetAmount,
          target_reward: rule.targetReward,
          sale_count: periodSales.length,
          return_count: periodReturns.length,
          gross_sales: grossSales,
          returns_total: returnsTotal,
          net_sales: Number(paidSnapshot.net_sales),
          targets_reached: paidSnapshot.targets_reached,
          commission_earned: Number(paidSnapshot.commission_earned),
          adjustments: adjAmt,
          net_payable: netPayable,
          status: 'paid',
          paid_at: paidSnapshot.paid_at,
          paid_amount: paidSnapshot.paid_amount,
          amount_to_next_target: liveStats.amount_to_next_target,
          progress_text: liveStats.progress_text,
        });
      } else {
        const netSales = round2(grossSales - returnsTotal);
        const stats = computePeriodStats({
          netSales,
          targetAmount: rule.targetAmount,
          targetReward: rule.targetReward,
          adjustments: adjAmt,
          eligible: rule.eligible,
        });
        if (periodSales.length === 0 && periodReturns.length === 0 && adjAmt === 0 && pk !== currentPeriodKey) {
          continue;
        }
        report.push({
          employee_id: emp.id,
          name: emp.name,
          role_title: emp.role_title,
          period_key: pk,
          period_type: periodType,
          target_amount: rule.targetAmount,
          target_reward: rule.targetReward,
          sale_count: periodSales.length,
          return_count: periodReturns.length,
          gross_sales: grossSales,
          returns_total: returnsTotal,
          ...stats,
          status: 'unpaid',
          paid_at: null,
          paid_amount: 0,
        });
      }
    }
  }

  return {
    config: { ...cfg, periodType },
    currentPeriodKey,
    report,
  };
}

/**
 * Called inside return creation transaction when return falls on a sale made on/after newRuleFrom.
 * If original sale's period is already marked Paid, records negative adjustment on current period.
 */
function handleReturnPeriodAdjustment(db, { sale, returnId, refundAmount }) {
  if (!sale || !sale.salesperson_id) return;
  const cfg = getCommissionConfig(db);
  const saleDate = String(sale.created_at || '').slice(0, 10);
  if (saleDate < cfg.newRuleFrom) return;
  if (!cfg.includeEstimated && sale.bill_type !== 'gst') return;

  const origPeriodKey = getPeriodKey(saleDate, cfg.periodType);
  const paidRow = db
    .prepare(
      `SELECT * FROM commission_periods WHERE employee_id = ? AND period_key = ? AND period_type = ? AND status = 'paid'`
    )
    .get(sale.salesperson_id, origPeriodKey, cfg.periodType);

  if (!paidRow) return; // Unpaid periods auto-recalculate net sales dynamically!

  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(sale.salesperson_id);
  const rule = getEmployeeRule(emp, cfg);
  if (!rule.eligible) return;

  // Recompute total sales & returns (after this return) in that paid period to find exact commission delta
  const salesRows = db
    .prepare(
      `SELECT id, grand_total, created_at FROM sales
       WHERE salesperson_id = ? AND deleted_at IS NULL AND date(created_at) >= date(?)`
    )
    .all(emp.id, cfg.newRuleFrom)
    .filter((s) => getPeriodKey(s.created_at, cfg.periodType) === origPeriodKey);

  const returnRows = db
    .prepare(
      `SELECT sr.refund_amount, s.created_at AS orig_sale_created_at
       FROM sales_returns sr
       JOIN sales s ON s.id = sr.sale_id
       WHERE s.salesperson_id = ? AND sr.deleted_at IS NULL AND s.deleted_at IS NULL`
    )
    .all(emp.id)
    .filter((r) => getPeriodKey(r.orig_sale_created_at, cfg.periodType) === origPeriodKey);

  const gross = salesRows.reduce((s, r) => s + Number(r.grand_total || 0), 0);
  const allRet = returnRows.reduce((s, r) => s + Number(r.refund_amount || 0), 0);
  const newNet = Math.max(0, round2(gross - allRet));
  const newTargets = Math.floor(newNet / rule.targetAmount);
  const newEarned = round2(newTargets * rule.targetReward);

  // Sum any previous return adjustments already posted for this origPeriodKey
  const prevAdjForOrig = round2(
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS total FROM commission_adjustments
         WHERE employee_id = ? AND original_period_key = ?`
      )
      .get(emp.id, origPeriodKey)?.total || 0
  );

  const expectedTotalDrop = round2(newEarned - Number(paidRow.commission_earned || 0));
  const deltaThisReturn = round2(expectedTotalDrop - prevAdjForOrig);

  if (deltaThisReturn < 0) {
    const curPeriodKey = getPeriodKey(new Date().toISOString().slice(0, 10), cfg.periodType);
    db.prepare(
      `INSERT INTO commission_adjustments (
        employee_id, return_id, original_period_key, applied_period_key, amount, note
      ) VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      emp.id,
      returnId,
      origPeriodKey,
      curPeriodKey,
      deltaThisReturn,
      `Adjustment for return on ${sale.invoice_no} (already paid period ${origPeriodKey})`
    );
  }
}

module.exports = {
  getPeriodKey,
  getCommissionConfig,
  getEmployeeRule,
  computePeriodStats,
  buildTargetCommissionReport,
  handleReturnPeriodAdjustment,
};
