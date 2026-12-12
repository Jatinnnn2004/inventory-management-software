const express = require('express');
const XLSX = require('xlsx');
const PDFDocument = require('pdfkit');
const { getDb } = require('../db/connection');
const { authenticate, requireRole } = require('../middleware/auth');
const { round2 } = require('../utils/gst');

const router = express.Router();

function buildDateFilter(column, from, to, params) {
  let clause = '';
  if (from) {
    clause += ` AND date(${column}) >= date(?)`;
    params.push(from);
  }
  if (to) {
    clause += ` AND date(${column}) <= date(?)`;
    params.push(to);
  }
  return clause;
}

function getReportPayload(db, type, { from, to }) {
  if (type === 'sales') {
    const params = [];
    const where = buildDateFilter('created_at', from, to, params);
    const rows = db
      .prepare(
        `SELECT invoice_no, created_at, bill_type, customer_name, customer_phone,
                total_items, total_mrp, discount_amount, total_gst, grand_total,
                exchange_credit_used, net_paid, payment_mode, salesperson_name
         FROM sales WHERE deleted_at IS NULL ${where} ORDER BY id DESC`
      )
      .all(...params);
    const summary = {
      bills: rows.length,
      gross_total: round2(rows.reduce((s, r) => s + Number(r.grand_total || 0), 0)),
      net_paid: round2(rows.reduce((s, r) => s + Number(r.net_paid || 0), 0)),
      total_gst: round2(rows.reduce((s, r) => s + Number(r.total_gst || 0), 0)),
    };
    return { title: 'Sales Report', rows, summary };
  }

  if (type === 'inventory') {
    const rows = db
      .prepare(
        `SELECT p.name AS product_name, pt.name AS type_name, p.brand, p.category, p.hsn_code,
                pv.size, pv.colour, pv.barcode, pv.stock_qty, pv.low_stock_alert,
                pv.cost_price, pv.mrp, pv.selling_price,
                COALESCE((SELECT SUM(qty_remaining) FROM stock_lots sl WHERE sl.variant_id = pv.id AND sl.bill_type = 'gst' AND sl.deleted_at IS NULL), 0) AS gst_stock,
                COALESCE((SELECT SUM(qty_remaining) FROM stock_lots sl WHERE sl.variant_id = pv.id AND sl.bill_type = 'estimate' AND sl.deleted_at IS NULL), 0) AS est_stock,
                round(COALESCE((SELECT SUM(qty_remaining * unit_cost) FROM stock_lots sl WHERE sl.variant_id = pv.id AND sl.bill_type = 'gst' AND sl.deleted_at IS NULL), 0), 2) AS gst_cost_valuation,
                round(COALESCE((SELECT SUM(qty_remaining * unit_cost) FROM stock_lots sl WHERE sl.variant_id = pv.id AND sl.bill_type = 'estimate' AND sl.deleted_at IS NULL), 0), 2) AS est_cost_valuation,
                round(COALESCE((SELECT SUM(qty_remaining * unit_cost) FROM stock_lots sl WHERE sl.variant_id = pv.id AND sl.deleted_at IS NULL), pv.stock_qty * pv.cost_price), 2) AS cost_valuation,
                round(pv.stock_qty * pv.selling_price, 2) AS retail_valuation
         FROM product_variants pv
         JOIN products p ON p.id = pv.product_id
         JOIN product_types pt ON pt.id = p.product_type_id
         WHERE pv.is_active = 1 AND p.is_active = 1 AND pv.deleted_at IS NULL AND p.deleted_at IS NULL
         ORDER BY pt.sort_order ASC, p.name ASC, pv.size ASC, pv.colour ASC`
      )
      .all();
    const summary = {
      total_skus: rows.length,
      total_units: rows.reduce((s, r) => s + Number(r.stock_qty || 0), 0),
      gst_cost_valuation: round2(rows.reduce((s, r) => s + Number(r.gst_cost_valuation || 0), 0)),
      est_cost_valuation: round2(rows.reduce((s, r) => s + Number(r.est_cost_valuation || 0), 0)),
      total_cost_valuation: round2(rows.reduce((s, r) => s + Number(r.cost_valuation || 0), 0)),
      total_retail_valuation: round2(rows.reduce((s, r) => s + Number(r.retail_valuation || 0), 0)),
    };
    return { title: 'Inventory & Stock Valuation (Size/Colour & Lots)', rows, summary };
  }

  if (type === 'pnl' || type === 'balance-sheet') {
    const sParams = [];
    const sWhere = buildDateFilter('s.created_at', from, to, sParams);
    const salesAgg = db
      .prepare(
        `SELECT COALESCE(SUM(s.grand_total), 0) AS gross_sales,
                COALESCE(SUM(s.total_gst), 0) AS output_gst,
                COALESCE(SUM(s.net_paid), 0) AS net_collected,
                COALESCE(SUM(s.split_cash), 0) AS cash_collected,
                COALESCE(SUM(s.split_upi), 0) AS upi_collected,
                COALESCE(SUM(s.split_card), 0) AS card_collected,
                COALESCE(SUM(
                  COALESCE(
                    (SELECT SUM(sil.qty_allocated * sil.unit_cost)
                     FROM sale_item_lots sil
                     JOIN sale_items si2 ON si2.id = sil.sale_item_id
                     WHERE si2.sale_id = s.id),
                    s.total_cost
                  )
                ), 0) AS gross_cogs
         FROM sales s WHERE s.deleted_at IS NULL ${sWhere}`
      )
      .get(...sParams);

    const rParams = [];
    const rWhere = buildDateFilter('sr.created_at', from, to, rParams);
    const returnsAgg = db
      .prepare(
        `SELECT COALESCE(SUM(sr.refund_amount), 0) AS total_returns,
                COALESCE(SUM(CASE WHEN sr.refund_method = 'refund' THEN sr.refund_amount ELSE 0 END), 0) AS cash_refunds,
                COALESCE(SUM(sr.gst_reversed), 0) AS gst_reversed,
                COALESCE(SUM(CASE WHEN sr.return_type = 'usage' THEN COALESCE(si.cost_price, 0) * sr.qty ELSE 0 END), 0) AS usage_cost_restored,
                COALESCE(SUM(CASE WHEN sr.return_type = 'wastage' THEN COALESCE(si.cost_price, 0) * sr.qty ELSE 0 END), 0) AS wastage_loss
         FROM sales_returns sr
         LEFT JOIN sale_items si ON si.id = sr.sale_item_id
         WHERE sr.deleted_at IS NULL ${rWhere}`
      )
      .get(...rParams);

    const cParams = [];
    const cWhere = buildDateFilter('created_at', from, to, cParams);
    const commAgg = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS net_commission FROM employee_transactions WHERE type = 'commission' ${cWhere}`
      )
      .get(...cParams);

    const eParams = [];
    const eWhere = buildDateFilter('expense_date', from, to, eParams);
    const expenseByCategory = db
      .prepare(
        `SELECT COALESCE(NULLIF(TRIM(category), ''), 'General') AS category,
                COUNT(*) AS entries,
                round(COALESCE(SUM(amount), 0), 2) AS total
         FROM expenses
         WHERE deleted_at IS NULL ${eWhere}
         GROUP BY COALESCE(NULLIF(TRIM(category), ''), 'General')
         ORDER BY total DESC`
      )
      .all(...eParams);
    const operatingExpenses = round2(expenseByCategory.reduce((s, r) => s + Number(r.total || 0), 0));

    const netSalesInclGst = round2(salesAgg.gross_sales - returnsAgg.total_returns);
    const netGst = round2(salesAgg.output_gst - returnsAgg.gst_reversed);
    const netRevenueExclGst = round2(netSalesInclGst - netGst);
    const netCogs = round2(salesAgg.gross_cogs - returnsAgg.usage_cost_restored);
    const grossProfit = round2(netRevenueExclGst - netCogs);
    const netProfit = round2(grossProfit - commAgg.net_commission - operatingExpenses);

    if (type === 'pnl') {
      const rows = [
        { metric: 'Gross Sales (Incl. GST)', amount: round2(salesAgg.gross_sales) },
        { metric: 'Less: Sales Returns & Exchanges', amount: -round2(returnsAgg.total_returns) },
        { metric: 'Net Sales (Incl. GST)', amount: netSalesInclGst },
        { metric: 'Less: Net GST Collected', amount: -netGst },
        { metric: 'Net Revenue (Excl. GST)', amount: netRevenueExclGst },
        { metric: 'Cost of Goods Sold (Net of Restocks)', amount: -netCogs },
        { metric: 'Included Wastage Return Loss (Cost)', amount: round2(returnsAgg.wastage_loss) },
        { metric: 'Gross Profit', amount: grossProfit },
        { metric: 'Less: Net Staff Commissions', amount: -round2(commAgg.net_commission) },
        { metric: 'Less: Shop Operating Expenses', amount: -operatingExpenses },
        { metric: 'Net Profit', amount: netProfit },
      ];
      return {
        title: 'Profit & Loss Report',
        rows,
        summary: {
          net_sales: netSalesInclGst,
          net_revenue_excl_gst: netRevenueExclGst,
          net_cogs: netCogs,
          wastage_loss: round2(returnsAgg.wastage_loss),
          net_commission: round2(commAgg.net_commission),
          operating_expenses: operatingExpenses,
          net_profit: netProfit,
        },
      };
    }

    const pParams = [];
    const pWhere = buildDateFilter('purchase_date', from, to, pParams);
    const purchaseAgg = db
      .prepare(
        `SELECT COALESCE(SUM(total_amount), 0) AS total_purchases,
                COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_amount ELSE amount_paid END), 0) AS purchases_paid
         FROM purchases
         WHERE deleted_at IS NULL ${pWhere}`
      )
      .get(...pParams);

    const stockValuation = round2(
      db
        .prepare(
          `SELECT COALESCE(SUM(qty_remaining * unit_cost), 0) AS val
           FROM stock_lots WHERE deleted_at IS NULL AND qty_remaining > 0`
        )
        .get().val
    );
    const creditLiability = round2(
      db.prepare(`SELECT COALESCE(SUM(balance), 0) AS bal FROM customer_credits WHERE balance > 0`).get().bal
    );

    const totalIncome = netSalesInclGst;
    const totalOutflows = round2(
      operatingExpenses + Number(commAgg.net_commission || 0) + Number(purchaseAgg.purchases_paid || 0) + Number(returnsAgg.cash_refunds || 0)
    );
    const netBalance = round2(Number(salesAgg.net_collected || 0) - totalOutflows);

    const rows = [
      { section: 'INCOME', particular: 'Gross Sales Revenue (Incl. GST)', income: round2(salesAgg.gross_sales), expense: 0 },
      { section: 'INCOME', particular: '  - Cash Collected', income: round2(salesAgg.cash_collected), expense: 0 },
      { section: 'INCOME', particular: '  - UPI Collected', income: round2(salesAgg.upi_collected), expense: 0 },
      { section: 'INCOME', particular: '  - Card Collected', income: round2(salesAgg.card_collected), expense: 0 },
      { section: 'INCOME', particular: 'Less: Sales Returns & Exchanges', income: -round2(returnsAgg.total_returns), expense: 0 },
      { section: 'INCOME', particular: 'Total Net Sales Income', income: totalIncome, expense: 0 },
      ...expenseByCategory.map((ec) => ({
        section: 'EXPENSE',
        particular: `Shop Expense — ${ec.category} (${ec.entries})`,
        income: 0,
        expense: round2(ec.total),
      })),
      { section: 'EXPENSE', particular: 'Total Shop Operating Expenses', income: 0, expense: operatingExpenses },
      { section: 'EXPENSE', particular: 'Staff Commissions', income: 0, expense: round2(commAgg.net_commission) },
      { section: 'EXPENSE', particular: 'Stock Purchases Paid', income: 0, expense: round2(purchaseAgg.purchases_paid) },
      { section: 'EXPENSE', particular: 'Cash Refunds Given (Returns)', income: 0, expense: round2(returnsAgg.cash_refunds) },
      { section: 'SUMMARY', particular: 'Total Expenses & Outflows', income: 0, expense: totalOutflows },
      { section: 'SUMMARY', particular: 'Net Cashflow Balance (Collected - Outflows)', income: netBalance >= 0 ? netBalance : 0, expense: netBalance < 0 ? Math.abs(netBalance) : 0 },
      { section: 'SUMMARY', particular: 'Net Profit (After COGS, Commissions & Shop Expenses)', income: netProfit >= 0 ? netProfit : 0, expense: netProfit < 0 ? Math.abs(netProfit) : 0 },
      { section: 'POSITION', particular: 'Closing Stock Value (at Cost)', income: stockValuation, expense: 0 },
      { section: 'POSITION', particular: 'Customer Store Credit Liability', income: 0, expense: creditLiability },
    ];

    return {
      title: 'Balance Sheet (Income & Expenses)',
      rows,
      summary: {
        total_income: totalIncome,
        shop_expenses: operatingExpenses,
        purchases_paid: round2(purchaseAgg.purchases_paid),
        total_expenses_outflows: totalOutflows,
        net_balance: netBalance,
        net_profit: netProfit,
        closing_stock_cost: stockValuation,
      },
    };
  }

  if (type === 'gst') {
    const sParams = [];
    const sWhere = buildDateFilter('s.created_at', from, to, sParams);
    const saleLines = db
      .prepare(
        `SELECT si.gst_rate,
                SUM(si.taxable_value) AS taxable,
                SUM(si.cgst_amount) AS cgst,
                SUM(si.sgst_amount) AS sgst,
                SUM(si.igst_amount) AS igst,
                SUM(si.gst_amount) AS total_gst
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         WHERE s.bill_type = 'gst' ${sWhere}
         GROUP BY si.gst_rate`
      )
      .all(...sParams);

    const rParams = [];
    const rWhere = buildDateFilter('sr.created_at', from, to, rParams);
    const returnLines = db
      .prepare(
        `SELECT si.gst_rate,
                SUM(sr.taxable_reversed) AS taxable_rev,
                SUM(sr.cgst_reversed) AS cgst_rev,
                SUM(sr.sgst_reversed) AS sgst_rev,
                SUM(sr.igst_reversed) AS igst_rev,
                SUM(sr.gst_reversed) AS gst_rev
         FROM sales_returns sr
         JOIN sales s ON s.id = sr.sale_id
         JOIN sale_items si ON si.id = sr.sale_item_id
         WHERE s.bill_type = 'gst' ${rWhere}
         GROUP BY si.gst_rate`
      )
      .all(...rParams);

    const retByRate = new Map(returnLines.map((r) => [Number(r.gst_rate), r]));
    const allRates = new Set([
      ...saleLines.map((s) => Number(s.gst_rate)),
      ...returnLines.map((r) => Number(r.gst_rate)),
    ]);

    const rows = Array.from(allRates)
      .sort((a, b) => a - b)
      .map((rate) => {
        const s = saleLines.find((x) => Number(x.gst_rate) === rate) || {};
        const r = retByRate.get(rate) || {};
        return {
          gst_rate: `${rate}%`,
          gross_taxable: round2(s.taxable || 0),
          returns_taxable: round2(r.taxable_rev || 0),
          net_taxable: round2((s.taxable || 0) - (r.taxable_rev || 0)),
          cgst: round2((s.cgst || 0) - (r.cgst_rev || 0)),
          sgst: round2((s.sgst || 0) - (r.sgst_rev || 0)),
          igst: round2((s.igst || 0) - (r.igst_rev || 0)),
          net_gst: round2((s.total_gst || 0) - (r.gst_rev || 0)),
        };
      });

    const summary = {
      net_taxable: round2(rows.reduce((s, r) => s + r.net_taxable, 0)),
      net_cgst: round2(rows.reduce((s, r) => s + r.cgst, 0)),
      net_sgst: round2(rows.reduce((s, r) => s + r.sgst, 0)),
      net_igst: round2(rows.reduce((s, r) => s + r.igst, 0)),
      net_gst: round2(rows.reduce((s, r) => s + r.net_gst, 0)),
    };
    return { title: 'GST Report (Net of Returns)', rows, summary };
  }

  if (type === 'product-sales') {
    const params = [];
    const where = buildDateFilter('s.created_at', from, to, params);
    const rows = db
      .prepare(
        `SELECT p.name AS product_name, pt.name AS type_name,
                SUM(si.qty) AS qty_sold,
                round(SUM(si.net_line_amount), 2) AS gross_revenue,
                round(SUM(si.cost_price * si.qty), 2) AS total_cost,
                round(SUM(si.net_line_amount - si.gst_amount - si.cost_price * si.qty), 2) AS net_margin
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         JOIN products p ON p.id = si.product_id
         JOIN product_types pt ON pt.id = si.product_type_id
         WHERE 1=1 ${where}
         GROUP BY p.id
         ORDER BY qty_sold DESC`
      )
      .all(...params);
    return { title: 'Product-wise Sales Report', rows, summary: { products_sold: rows.length } };
  }

  if (type === 'size-sales') {
    const params = [];
    const where = buildDateFilter('s.created_at', from, to, params);
    const rows = db
      .prepare(
        `SELECT p.name AS product_name, si.size, si.colour,
                SUM(si.qty) AS qty_sold,
                round(SUM(si.net_line_amount), 2) AS revenue,
                pv.stock_qty AS current_stock
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         JOIN products p ON p.id = si.product_id
         JOIN product_variants pv ON pv.id = si.variant_id
         WHERE (si.size != '' OR si.colour != '') ${where}
         GROUP BY si.variant_id
         ORDER BY qty_sold DESC`
      )
      .all(...params);
    return { title: 'Size & Colour-wise Sales Report', rows, summary: { variants_sold: rows.length } };
  }

  if (type === 'employee-sales') {
    const params = [];
    const where = buildDateFilter('s.created_at', from, to, params);
    const rows = db
      .prepare(
        `SELECT s.salesperson_name AS employee_name,
                COUNT(*) AS bills,
                round(SUM(s.grand_total), 2) AS gross_sales,
                round(COALESCE((
                  SELECT SUM(sr.refund_amount) FROM sales_returns sr
                  JOIN sales s2 ON s2.id = sr.sale_id
                  WHERE COALESCE(s2.salesperson_id, 0) = COALESCE(s.salesperson_id, 0)
                ), 0), 2) AS returns_amount
         FROM sales s
         WHERE 1=1 ${where}
         GROUP BY COALESCE(s.salesperson_id, 0), s.salesperson_name
         ORDER BY gross_sales DESC`
      )
      .all(...params);
    return { title: 'Employee-wise Sales Report', rows, summary: { employees: rows.length } };
  }

  if (type === 'low-stock') {
    const rows = db
      .prepare(
        `SELECT p.name AS product_name, pt.name AS type_name, pv.size, pv.colour,
                pv.barcode, pv.stock_qty, pv.low_stock_alert
         FROM product_variants pv
         JOIN products p ON p.id = pv.product_id
         JOIN product_types pt ON pt.id = p.product_type_id
         WHERE pv.is_active = 1 AND p.is_active = 1 AND pv.stock_qty <= pv.low_stock_alert
         ORDER BY pv.stock_qty ASC, p.name ASC`
      )
      .all();
    return { title: 'Low Stock Variant Alert Report', rows, summary: { low_stock_variants: rows.length } };
  }

  if (type === 'day-end') {
    const targetDate = from || new Date().toISOString().slice(0, 10);
    const salesAgg = db
      .prepare(
        `SELECT COUNT(*) AS bills,
                COALESCE(SUM(grand_total), 0) AS gross_total,
                COALESCE(SUM(exchange_credit_used), 0) AS credit_used,
                COALESCE(SUM(net_paid), 0) AS net_collected,
                COALESCE(SUM(split_cash), 0) AS cash_collected,
                COALESCE(SUM(split_upi), 0) AS upi_collected,
                COALESCE(SUM(split_card), 0) AS card_collected
         FROM sales WHERE deleted_at IS NULL AND date(created_at) = date(?)`
      )
      .get(targetDate);

    const cashRefunds = db
      .prepare(
        `SELECT COALESCE(SUM(refund_amount), 0) AS total
         FROM sales_returns WHERE refund_method = 'refund' AND date(created_at) = date(?)`
      )
      .get(targetDate).total;

    const netCashInDrawer = round2(salesAgg.cash_collected - cashRefunds);
    const rows = [
      { item: 'Date', value: targetDate },
      { item: 'Total Bills', value: salesAgg.bills },
      { item: 'Gross Bill Total', value: round2(salesAgg.gross_total) },
      { item: 'Exchange Credit Applied', value: round2(salesAgg.credit_used) },
      { item: 'Cash Collected', value: round2(salesAgg.cash_collected) },
      { item: 'UPI Collected', value: round2(salesAgg.upi_collected) },
      { item: 'Card Collected', value: round2(salesAgg.card_collected) },
      { item: 'Cash Refunds Given', value: -round2(cashRefunds) },
      { item: 'Net Cash In Drawer', value: netCashInDrawer },
    ];
    return {
      title: `Day-End Cash Summary (${targetDate})`,
      rows,
      summary: {
        date: targetDate,
        bills: salesAgg.bills,
        net_collected: round2(salesAgg.net_collected),
        cash_collected: round2(salesAgg.cash_collected),
        upi_collected: round2(salesAgg.upi_collected),
        card_collected: round2(salesAgg.card_collected),
        cash_refunds: round2(cashRefunds),
        net_cash_in_drawer: netCashInDrawer,
      },
    };
  }

  if (type === 'customer-credits') {
    const rows = db
      .prepare(
        `SELECT cc.phone, cc.customer_name, cc.balance, cc.updated_at
         FROM customer_credits cc
         WHERE cc.balance > 0
         ORDER BY cc.balance DESC`
      )
      .all();
    const summary = {
      customers: rows.length,
      total_outstanding_credit: round2(rows.reduce((s, r) => s + Number(r.balance || 0), 0)),
    };
    return { title: 'Customer Store Credit Report', rows, summary };
  }

  throw Object.assign(new Error(`Unknown report type: ${type}`), { status: 400 });
}

router.get('/dashboard', authenticate, requireRole('admin'), (req, res) => {
  const db = getDb();
  const today = new Date().toISOString().slice(0, 10);

  const todaySales = db
    .prepare(
      `SELECT COUNT(*) AS bills,
              COALESCE(SUM(grand_total), 0) AS gross_sales,
              COALESCE(SUM(total_gst), 0) AS gst_total,
              COALESCE(SUM(total_cost), 0) AS total_cost,
              COALESCE(SUM(split_cash), 0) AS cash,
              COALESCE(SUM(split_upi), 0) AS upi,
              COALESCE(SUM(split_card), 0) AS card
       FROM sales WHERE date(created_at) = date(?)`
    )
    .get(today);

  const todayReturns = db
    .prepare(
      `SELECT COALESCE(SUM(sr.refund_amount), 0) AS returns_amt,
              COALESCE(SUM(sr.gst_reversed), 0) AS gst_rev,
              COALESCE(SUM(CASE WHEN sr.return_type = 'usage' THEN si.cost_price * sr.qty ELSE 0 END), 0) AS usage_cost_restored
       FROM sales_returns sr
       JOIN sale_items si ON si.id = sr.sale_item_id
       WHERE date(sr.created_at) = date(?)`
    )
    .get(today);

  const netSales = round2(todaySales.gross_sales - todayReturns.returns_amt);
  const netGst = round2(todaySales.gst_total - todayReturns.gst_rev);
  const netCost = round2(todaySales.total_cost - todayReturns.usage_cost_restored);
  const todayProfit = round2(netSales - netGst - netCost);

  const lowStock = db
    .prepare(
      `SELECT pv.id, p.name AS product_name, pt.name AS type_name, pv.size, pv.colour, pv.barcode, pv.stock_qty, pv.low_stock_alert
       FROM product_variants pv
       JOIN products p ON p.id = pv.product_id
       JOIN product_types pt ON pt.id = p.product_type_id
       WHERE pv.is_active = 1 AND p.is_active = 1 AND pv.stock_qty <= pv.low_stock_alert
       ORDER BY pv.stock_qty ASC LIMIT 12`
    )
    .all();

  const topProducts = db
    .prepare(
      `SELECT p.name AS product_name, SUM(si.qty) AS qty_sold, round(SUM(si.net_line_amount), 2) AS revenue
       FROM sale_items si
       JOIN products p ON p.id = si.product_id
       GROUP BY p.id
       ORDER BY qty_sold DESC LIMIT 8`
    )
    .all();

  const lowStockCount = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM product_variants pv JOIN products p ON p.id = pv.product_id
       WHERE pv.is_active = 1 AND p.is_active = 1 AND pv.stock_qty <= pv.low_stock_alert`
    )
    .get().cnt;

  res.json({
    today,
    kpis: {
      bills: todaySales.bills,
      gross_sales: round2(todaySales.gross_sales),
      returns: round2(todayReturns.returns_amt),
      net_sales: netSales,
      today_profit: todayProfit,
      low_stock_count: lowStockCount,
    },
    paymentSplit: {
      cash: round2(todaySales.cash),
      upi: round2(todaySales.upi),
      card: round2(todaySales.card),
    },
    lowStock,
    topProducts,
  });
});

router.get('/:type', authenticate, requireRole('admin'), (req, res, next) => {
  try {
    const { type } = req.params;
    const { from, to, format } = req.query;
    const db = getDb();
    const payload = getReportPayload(db, type, { from, to });

    if (format === 'xlsx' || format === 'csv') {
      const ws = XLSX.utils.json_to_sheet(payload.rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, type.slice(0, 31));
      if (format === 'csv') {
        const csv = XLSX.utils.sheet_to_csv(ws);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${type}-report.csv"`);
        return res.send(csv);
      }
      const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${type}-report.xlsx"`);
      return res.send(buf);
    }

    if (format === 'pdf') {
      const doc = new PDFDocument({ size: 'A4', margin: 36 });
      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${type}-report.pdf"`);
        res.send(Buffer.concat(chunks));
      });

      const shopRow = db.prepare(`SELECT value FROM settings WHERE key = 'shop_name'`).get();
      doc.font('Helvetica-Bold').fontSize(15).text(shopRow?.value || 'BEAUTY & MORE', { align: 'center' });
      doc.fontSize(12).text(payload.title, { align: 'center' });
      if (from || to) {
        doc.font('Helvetica').fontSize(9).text(`Period: ${from || 'Start'} to ${to || 'Today'}`, {
          align: 'center',
        });
      }
      doc.moveDown(0.8);

      const cols = payload.rows.length > 0 ? Object.keys(payload.rows[0]) : [];
      if (cols.length === 0) {
        doc.font('Helvetica').fontSize(10).text('No records for selected filters.');
      } else {
        const colW = Math.floor((doc.page.width - 72) / cols.length);
        doc.font('Helvetica-Bold').fontSize(8);
        let y = doc.y;
        cols.forEach((c, i) => {
          doc.text(c.replace(/_/g, ' ').toUpperCase(), 36 + i * colW, y, {
            width: colW - 4,
            lineBreak: false,
          });
        });
        doc.moveDown(0.8);

        doc.font('Helvetica').fontSize(8);
        for (const r of payload.rows.slice(0, 250)) {
          if (doc.y > doc.page.height - 50) doc.addPage();
          const rowY = doc.y;
          cols.forEach((c, i) => {
            doc.text(String(r[c] ?? ''), 36 + i * colW, rowY, {
              width: colW - 4,
              lineBreak: false,
            });
          });
          doc.moveDown(0.75);
        }
      }
      doc.end();
      return;
    }

    res.json(payload);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
