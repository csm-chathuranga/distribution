const router = require('express').Router();
const authorize = require('../middleware/authorize');
const { QueryTypes, Op } = require('sequelize');

router.get('/sales-summary', authorize('reports.sales'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { from, to } = req.query;
    const rows = await sequelize.query(`
      SELECT i.invoice_date, i.invoice_number,
        c.name AS customer_name,
        i.subtotal, i.vat_amount, i.total_amount, i.balance_due
      FROM invoices i
      JOIN customers c ON c.id = i.customer_id
      WHERE i.status IN ('POSTED','PAID','PARTIAL')
        ${from ? 'AND i.invoice_date >= :from' : ''}
        ${to ? 'AND i.invoice_date <= :to' : ''}
      ORDER BY i.invoice_date DESC
    `, { type: QueryTypes.SELECT, replacements: { from, to } });

    const [totals] = await sequelize.query(`
      SELECT COUNT(i.id) AS invoice_count,
        SUM(i.total_amount) AS total_sales,
        SUM(i.vat_amount) AS total_vat,
        SUM(i.paid_amount) AS total_collected
      FROM invoices i
      WHERE i.status IN ('POSTED','PAID','PARTIAL')
        ${from ? 'AND i.invoice_date >= :from' : ''}
        ${to ? 'AND i.invoice_date <= :to' : ''}
    `, { type: QueryTypes.SELECT, replacements: { from, to } });

    res.json({ rows, totals: totals || {} });
  } catch (err) { next(err); }
});

router.get('/aged-debtors', authorize('reports.finance'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const raw = await sequelize.query(`
      SELECT c.id, c.name AS customer_name, c.code,
        SUM(CASE WHEN DATEDIFF(CURDATE(), i.due_date) <= 30 THEN i.balance_due ELSE 0 END) AS current,
        SUM(CASE WHEN DATEDIFF(CURDATE(), i.due_date) BETWEEN 31 AND 60 THEN i.balance_due ELSE 0 END) AS days_31_60,
        SUM(CASE WHEN DATEDIFF(CURDATE(), i.due_date) BETWEEN 61 AND 90 THEN i.balance_due ELSE 0 END) AS days_61_90,
        SUM(CASE WHEN DATEDIFF(CURDATE(), i.due_date) > 90 THEN i.balance_due ELSE 0 END) AS over_90,
        SUM(i.balance_due) AS total
      FROM customers c
      JOIN invoices i ON i.customer_id = c.id
      WHERE i.status IN ('POSTED','PARTIAL','OVERDUE') AND i.balance_due > 0
      GROUP BY c.id
      ORDER BY total DESC
    `, { type: QueryTypes.SELECT });

    const totals = raw.reduce((acc, r) => {
      acc.current    += parseFloat(r.current    || 0);
      acc.days_31_60 += parseFloat(r.days_31_60 || 0);
      acc.days_61_90 += parseFloat(r.days_61_90 || 0);
      acc.over_90    += parseFloat(r.over_90    || 0);
      acc.total      += parseFloat(r.total      || 0);
      return acc;
    }, { current: 0, days_31_60: 0, days_61_90: 0, over_90: 0, total: 0 });

    res.json({ rows: raw, totals });
  } catch (err) { next(err); }
});

router.get('/stock-movement', authorize('reports.inventory'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { warehouse_id, product_id, from, to } = req.query;
    const rows = await sequelize.query(`
      SELECT sm.created_at AS movement_date, sm.movement_type, sm.quantity,
        p.sku, p.name AS product_name, w.name AS warehouse_name,
        CONCAT(sm.source_type, ' #', sm.source_id) AS reference
      FROM stock_movements sm
      JOIN products p ON p.id = sm.product_id
      JOIN warehouses w ON w.id = sm.warehouse_id
      WHERE 1=1
        ${warehouse_id ? 'AND sm.warehouse_id = :warehouse_id' : ''}
        ${product_id ? 'AND sm.product_id = :product_id' : ''}
        ${from ? 'AND DATE(sm.created_at) >= :from' : ''}
        ${to ? 'AND DATE(sm.created_at) <= :to' : ''}
      ORDER BY sm.created_at DESC
      LIMIT 500
    `, { type: QueryTypes.SELECT, replacements: { warehouse_id, product_id, from, to } });
    res.json({ rows });
  } catch (err) { next(err); }
});

router.get('/profit-loss', authorize('reports.finance'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { from, to } = req.query;
    const rows = await sequelize.query(`
      SELECT a.type, a.name, a.code,
        COALESCE(SUM(jl.debit),0) AS total_debit,
        COALESCE(SUM(jl.credit),0) AS total_credit
      FROM accounts a
      LEFT JOIN journal_lines jl ON jl.account_id = a.id
      LEFT JOIN journal_entries je ON je.id = jl.journal_id
        ${from ? 'AND DATE(je.entry_date) >= :from' : ''}
        ${to   ? 'AND DATE(je.entry_date) <= :to'   : ''}
      WHERE a.type IN ('REVENUE','EXPENSE','COGS')
      GROUP BY a.id
      ORDER BY a.type, a.code
    `, { type: QueryTypes.SELECT, replacements: { from, to } });

    const toAmount = (r) => {
      if (r.type === 'REVENUE') return parseFloat(r.total_credit) - parseFloat(r.total_debit);
      return parseFloat(r.total_debit) - parseFloat(r.total_credit);
    };

    const revenue  = rows.filter(r => r.type === 'REVENUE').map(r => ({ name: r.name, amount: toAmount(r) }));
    const cogs     = rows.filter(r => r.type === 'COGS').map(r => ({ name: r.name, amount: toAmount(r) }));
    const expenses = rows.filter(r => r.type === 'EXPENSE').map(r => ({ name: r.name, amount: toAmount(r) }));

    const total_revenue  = revenue.reduce((s, r) => s + r.amount, 0);
    const total_cogs     = cogs.reduce((s, r) => s + r.amount, 0);
    const total_expenses = expenses.reduce((s, r) => s + r.amount, 0);
    const gross_profit   = total_revenue - total_cogs;
    const net_profit     = gross_profit - total_expenses;

    res.json({ revenue, cogs, expenses, totals: { total_revenue, total_cogs, gross_profit, total_expenses, net_profit } });
  } catch (err) { next(err); }
});

router.get('/low-stock', authorize('reports.inventory'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const result = await sequelize.query(`
      SELECT p.id, p.sku, p.name, p.reorder_point, s.quantity, w.name AS warehouse
      FROM stock s
      JOIN products p ON p.id = s.product_id
      JOIN warehouses w ON w.id = s.warehouse_id
      WHERE s.quantity <= p.reorder_point AND p.reorder_point > 0
      ORDER BY s.quantity ASC
    `, { type: QueryTypes.SELECT });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/vat-summary', authorize('reports.finance'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { from, to } = req.query;
    const dateFilter = (col) =>
      (from ? `AND ${col} >= :from` : '') + (to ? ` AND ${col} <= :to` : '');
    const [outputRows, inputRows] = await Promise.all([
      sequelize.query(`
        SELECT DATE_FORMAT(invoice_date, '%Y-%m') AS month,
          SUM(vat_amount) AS output_vat, SUM(subtotal) AS subtotal, SUM(total_amount) AS total
        FROM invoices
        WHERE status IN ('POSTED','PARTIAL','PAID','OVERDUE')
          AND invoice_type != 'CREDIT_NOTE'
          ${dateFilter('invoice_date')}
        GROUP BY DATE_FORMAT(invoice_date, '%Y-%m')
        ORDER BY month DESC
      `, { type: QueryTypes.SELECT, replacements: { from, to } }),
      sequelize.query(`
        SELECT DATE_FORMAT(grn_date, '%Y-%m') AS month, SUM(vat_amount) AS input_vat
        FROM goods_received
        WHERE status = 'POSTED'
          ${dateFilter('grn_date')}
        GROUP BY DATE_FORMAT(grn_date, '%Y-%m')
      `, { type: QueryTypes.SELECT, replacements: { from, to } }),
    ]);
    const months = [...new Set([...outputRows.map(r => r.month), ...inputRows.map(r => r.month)])].sort().reverse();
    const result = months.map(month => {
      const out = outputRows.find(r => r.month === month) || {};
      const inp = inputRows.find(r => r.month === month) || {};
      return {
        month,
        subtotal:   parseFloat(out.subtotal   || 0),
        output_vat: parseFloat(out.output_vat || 0),
        input_vat:  parseFloat(inp.input_vat  || 0),
        net_vat:    parseFloat(out.output_vat || 0) - parseFloat(inp.input_vat || 0),
      };
    });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/customer-statement/:customerId', authorize('reports.finance'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { customerId } = req.params;
    const { from, to } = req.query;
    const [invoices, receipts] = await Promise.all([
      sequelize.query(`
        SELECT id, invoice_number AS reference, invoice_date AS date,
          total_amount AS debit, 0 AS credit, invoice_type, status, balance_due
        FROM invoices
        WHERE customer_id = :cid AND status IN ('POSTED','PARTIAL','PAID','OVERDUE')
          ${from ? 'AND invoice_date >= :from' : ''}
          ${to ? 'AND invoice_date <= :to' : ''}
        ORDER BY invoice_date
      `, { type: QueryTypes.SELECT, replacements: { cid: customerId, from, to } }),
      sequelize.query(`
        SELECT id, receipt_number AS reference, receipt_date AS date,
          0 AS debit, total_amount AS credit, 'RECEIPT' AS invoice_type, status, 0 AS balance_due
        FROM receipts
        WHERE customer_id = :cid
          ${from ? 'AND receipt_date >= :from' : ''}
          ${to ? 'AND receipt_date <= :to' : ''}
        ORDER BY receipt_date
      `, { type: QueryTypes.SELECT, replacements: { cid: customerId, from, to } }),
    ]);
    const rows = [...invoices, ...receipts].sort((a, b) => new Date(a.date) - new Date(b.date));
    let balance = 0;
    const result = rows.map(r => {
      balance += parseFloat(r.debit || 0) - parseFloat(r.credit || 0);
      return { ...r, running_balance: balance };
    });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/product-profitability', authorize('reports.finance'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { from, to } = req.query;
    const result = await sequelize.query(`
      SELECT p.id, p.sku, p.name,
        SUM(il.quantity) AS qty_sold,
        SUM(il.line_total) AS revenue,
        SUM(il.quantity * il.cost_price) AS cost,
        SUM(il.line_total) - SUM(il.quantity * il.cost_price) AS gross_profit,
        ROUND((SUM(il.line_total) - SUM(il.quantity * il.cost_price)) / NULLIF(SUM(il.line_total),0) * 100, 2) AS gp_pct
      FROM invoice_lines il
      JOIN invoices i ON i.id = il.invoice_id
      JOIN products p ON p.id = il.product_id
      WHERE i.status IN ('POSTED','PARTIAL','PAID','OVERDUE')
        AND i.invoice_type != 'CREDIT_NOTE'
        ${from ? 'AND i.invoice_date >= :from' : ''}
        ${to ? 'AND i.invoice_date <= :to' : ''}
      GROUP BY p.id
      ORDER BY gross_profit DESC
    `, { type: QueryTypes.SELECT, replacements: { from, to } });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/reorder-suggestions', authorize('reports.inventory'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const result = await sequelize.query(`
      SELECT p.id AS product_id, p.sku, p.name, p.reorder_point, p.cost_price,
        s.quantity AS current_stock, w.id AS warehouse_id, w.name AS warehouse,
        COALESCE(sales.avg_monthly, 0) AS avg_monthly_sales,
        GREATEST(p.reorder_point, ROUND(COALESCE(sales.avg_monthly, 0) * 3 - s.quantity, 0)) AS suggested_order
      FROM stock s
      JOIN products p ON p.id = s.product_id
      JOIN warehouses w ON w.id = s.warehouse_id
      LEFT JOIN (
        SELECT il.product_id, SUM(il.quantity) / 3 AS avg_monthly
        FROM invoice_lines il
        JOIN invoices i ON i.id = il.invoice_id
        WHERE i.status IN ('POSTED','PARTIAL','PAID','OVERDUE')
          AND i.invoice_date >= DATE_SUB(CURDATE(), INTERVAL 90 DAY)
        GROUP BY il.product_id
      ) sales ON sales.product_id = p.id
      WHERE s.quantity <= p.reorder_point AND p.reorder_point > 0
      ORDER BY s.quantity ASC
    `, { type: QueryTypes.SELECT });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/sales-rep-kpi', authorize('reports.sales'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { year, month } = req.query;
    const currentDate = new Date();
    const y = year || currentDate.getFullYear();
    const m = month || (currentDate.getMonth() + 1);
    const company_id = req.user.Branch?.company_id;
    const result = await sequelize.query(`
      SELECT u.id, u.name AS rep_name, u.email,
        COUNT(i.id) AS invoice_count,
        COALESCE(SUM(i.total_amount), 0) AS total_sales,
        COALESCE(SUM(i.paid_amount), 0) AS collected,
        COUNT(DISTINCT i.customer_id) AS customers_served
      FROM users u
      JOIN branches b ON b.id = u.branch_id
      LEFT JOIN invoices i ON i.sales_rep_id = u.id
        AND YEAR(i.invoice_date) = :year
        AND MONTH(i.invoice_date) = :month
        AND i.status IN ('POSTED','PARTIAL','PAID','OVERDUE')
      WHERE b.company_id = :company_id AND u.is_active = 1
      GROUP BY u.id
      ORDER BY total_sales DESC
    `, { type: QueryTypes.SELECT, replacements: { year: y, month: m, company_id } });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/stock-matrix', authorize('reports.inventory'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const rows = await sequelize.query(`
      SELECT p.id AS product_id, p.sku, p.name, p.selling_price, p.cost_price,
             p.reorder_point, p.is_active,
             w.id AS warehouse_id, w.name AS warehouse_name,
             COALESCE(s.quantity, 0) AS quantity
      FROM products p
      CROSS JOIN warehouses w
      LEFT JOIN stock s ON s.product_id = p.id AND s.warehouse_id = w.id
      WHERE p.is_active = 1
      ORDER BY p.name ASC, w.name ASC
    `, { type: QueryTypes.SELECT });

    const warehouseMap = {};
    const productMap = {};
    rows.forEach(r => {
      warehouseMap[r.warehouse_id] = r.warehouse_name;
      if (!productMap[r.product_id]) {
        productMap[r.product_id] = {
          id: r.product_id, sku: r.sku, name: r.name,
          selling_price: r.selling_price, cost_price: r.cost_price,
          reorder_point: r.reorder_point, stock: {},
        };
      }
      productMap[r.product_id].stock[r.warehouse_id] = Number(r.quantity);
    });

    res.json({
      warehouses: Object.entries(warehouseMap).map(([id, name]) => ({ id: Number(id), name })),
      products: Object.values(productMap),
    });
  } catch (err) { next(err); }
});

router.get('/fast-movers', authorize('reports.sales'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { days = 30, limit = 20 } = req.query;
    const rows = await sequelize.query(`
      SELECT p.id, p.sku, p.name,
        SUM(il.quantity)   AS units_sold,
        SUM(il.line_total) AS revenue,
        COUNT(DISTINCT i.id) AS invoice_count,
        COUNT(DISTINCT i.customer_id) AS customers,
        SUM(il.quantity * il.cost_price) AS cost,
        ROUND((SUM(il.line_total) - SUM(il.quantity * il.cost_price)) / NULLIF(SUM(il.line_total),0) * 100, 1) AS gp_pct
      FROM invoice_lines il
      JOIN invoices i ON i.id = il.invoice_id
      JOIN products  p ON p.id = il.product_id
      WHERE i.status IN ('POSTED','PARTIAL','PAID','OVERDUE')
        AND i.invoice_type != 'CREDIT_NOTE'
        AND i.invoice_date >= DATE_SUB(CURDATE(), INTERVAL :days DAY)
      GROUP BY p.id
      ORDER BY units_sold DESC
      LIMIT :lim
    `, { type: QueryTypes.SELECT, replacements: { days: Number(days), lim: Number(limit) } });
    res.json(rows);
  } catch (err) { next(err); }
});

router.get('/best-routes', authorize('reports.sales'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { days = 30 } = req.query;
    const rows = await sequelize.query(`
      SELECT r.id, r.name AS route_name,
        COALESCE(u.name,'Unassigned') AS sales_rep,
        COUNT(DISTINCT i.id)          AS invoice_count,
        COUNT(DISTINCT i.customer_id) AS customers_served,
        COALESCE(SUM(i.total_amount),0) AS total_sales,
        COALESCE(SUM(i.paid_amount),0)  AS collected,
        COALESCE(SUM(i.balance_due),0)  AS outstanding,
        COALESCE(SUM(il.quantity),0)    AS units_sold
      FROM routes r
      LEFT JOIN users u ON u.id = r.sales_rep_id
      LEFT JOIN customers c ON c.route_id = r.id
      LEFT JOIN invoices i ON i.customer_id = c.id
        AND i.status IN ('POSTED','PARTIAL','PAID','OVERDUE')
        AND i.invoice_date >= DATE_SUB(CURDATE(), INTERVAL :days DAY)
      LEFT JOIN invoice_lines il ON il.invoice_id = i.id
      GROUP BY r.id
      ORDER BY total_sales DESC
    `, { type: QueryTypes.SELECT, replacements: { days: Number(days) } });
    res.json(rows);
  } catch (err) { next(err); }
});

router.get('/customer-ranking', authorize('reports.sales'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { days = 90 } = req.query;
    const rows = await sequelize.query(`
      SELECT c.id, c.name, c.code, c.customer_type, c.credit_limit,
        COALESCE(r.route_name,'—') AS route,
        COUNT(DISTINCT i.id)          AS invoice_count,
        COALESCE(SUM(i.total_amount),0) AS total_sales,
        COALESCE(SUM(i.paid_amount),0)  AS collected,
        COALESCE(SUM(i.balance_due),0)  AS outstanding,
        MAX(i.invoice_date)             AS last_invoice_date
      FROM customers c
      LEFT JOIN (SELECT id, name AS route_name FROM routes) r ON r.id = c.route_id
      LEFT JOIN invoices i ON i.customer_id = c.id
        AND i.status IN ('POSTED','PARTIAL','PAID','OVERDUE')
        AND i.invoice_date >= DATE_SUB(CURDATE(), INTERVAL :days DAY)
      WHERE c.is_active = 1
      GROUP BY c.id
      ORDER BY total_sales DESC
    `, { type: QueryTypes.SELECT, replacements: { days: Number(days) } });
    res.json(rows);
  } catch (err) { next(err); }
});

router.get('/daily-collections', async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const canViewAll = req.permissions?.has('sales.view_all') || req.permissions?.has('reports.sales');
    const { date, sales_rep_id } = req.query;
    const targetDate = date || new Date().toLocaleDateString('en-CA');
    const repId = canViewAll ? (sales_rep_id || null) : req.user.id;

    const rows = await sequelize.query(`
      SELECT
        r.id AS receipt_id,
        r.receipt_number,
        r.receipt_date,
        r.payment_method,
        ROUND(r.amount, 2) AS collected_amount,
        c.id   AS customer_id,
        c.name AS customer_name,
        c.phone AS customer_phone,
        COALESCE(i.invoice_number, '—') AS invoice_number,
        COALESCE(i.sales_rep_id, 0)     AS sales_rep_id,
        COALESCE(us.name, '—')          AS sales_rep_name,
        COALESCE(rt.name, '—')          AS route_name,
        COALESCE(uc.name, '—')          AS collected_by_name,
        ra.invoice_id,
        ROUND(ra.allocated_amount, 0)   AS allocated_amount
      FROM receipts r
      JOIN customers c ON c.id = r.customer_id
      LEFT JOIN receipt_allocations ra ON ra.receipt_id = r.id
      LEFT JOIN invoices i  ON i.id  = ra.invoice_id
      LEFT JOIN users us    ON us.id = i.sales_rep_id
      LEFT JOIN loading_sheets ls ON ls.id = i.loading_sheet_id
      LEFT JOIN routes rt   ON rt.id = ls.route_id
      LEFT JOIN users uc    ON uc.id = r.created_by
      WHERE DATE(r.receipt_date) = :date
        ${repId ? 'AND (i.sales_rep_id = :repId OR uc.id = :repId)' : ''}
      ORDER BY uc.name, r.id DESC
    `, { type: QueryTypes.SELECT, replacements: repId ? { date: targetDate, repId } : { date: targetDate } });

    const uniqueReceipts = [...new Map(rows.map(r => [r.receipt_id, r])).values()];
    const totalCollected = uniqueReceipts.reduce((s, r) => s + parseFloat(r.collected_amount), 0);

    res.json({
      date: targetDate,
      summary: {
        receipt_count:   uniqueReceipts.length,
        total_collected: totalCollected,
        cash_total:      uniqueReceipts.filter(r => r.payment_method === 'CASH').reduce((s, r) => s + parseFloat(r.collected_amount), 0),
        cheque_total:    uniqueReceipts.filter(r => r.payment_method === 'CHEQUE').reduce((s, r) => s + parseFloat(r.collected_amount), 0),
        transfer_total:  uniqueReceipts.filter(r => r.payment_method === 'BANK_TRANSFER').reduce((s, r) => s + parseFloat(r.collected_amount), 0),
      },
      rows,
    });
  } catch (err) { next(err); }
});

router.get('/daily-collections-print', authorize.any('sales.view_all', 'reports.sales', 'sales.create', 'sales.view_own'), async (req, res, next) => {
  try {
    const { LoadingSheet, LoadingSheetLine, Product, Invoice, Customer, Receipt, Cheque, User, Route, Vehicle, Company } = req.db;
    const canViewAll = req.permissions?.has('sales.view_all') || req.permissions?.has('reports.sales');
    const companyId  = req.user.Branch?.company_id ?? req.user.company_id;
    const company    = companyId ? await Company.findByPk(companyId, { attributes: ['id', 'name', 'address', 'phone'] }) : null;
    const { date, sales_rep_id } = req.query;
    const targetDate = date || new Date().toLocaleDateString('en-CA');
    const repId = canViewAll ? (sales_rep_id || null) : req.user.id;

    // Allow ±1 day on sheet_date so receipt date and loading sheet date can differ
    const d = new Date(targetDate);
    const dayBefore = new Date(d); dayBefore.setDate(d.getDate() - 1);
    const fmtD = dt => dt.toLocaleDateString('en-CA');
    const sheetWhere = { sheet_date: { [Op.between]: [fmtD(dayBefore), targetDate] } };
    if (repId) sheetWhere[Op.or] = [{ sales_rep_id: repId }, { driver_id: repId }];

    const sheets = await LoadingSheet.findAll({
      where: sheetWhere,
      include: [
        { model: LoadingSheetLine, as: 'Lines', include: [{ model: Product, attributes: ['id', 'name', 'sku', 'short_code', 'case_size'] }] },
        { model: Route,   attributes: ['id', 'name'] },
        { model: User, as: 'SalesRep', attributes: ['id', 'name'] },
        { model: User, as: 'Driver',   attributes: ['id', 'name'] },
        { model: Vehicle, attributes: ['id', 'registration_number'] },
        { model: Invoice, as: 'Invoices',
          attributes: ['id', 'invoice_number', 'total_amount', 'paid_amount', 'balance_due', 'status', 'customer_id'],
          include: [{ model: Customer, attributes: ['id', 'name', 'phone'] }],
        },
      ],
      order: [['sheet_date', 'DESC']],
    });

    const result = await Promise.all(sheets.map(async (sheet) => {
      const validInvoices = (sheet.Invoices || []).filter(i => ['POSTED', 'PAID', 'PARTIAL', 'DELIVERED'].includes(i.status));
      const customerIds   = [...new Set(validInvoices.map(i => i.customer_id))];

      // Find receipts collected by repId on targetDate (created_by = the collector)
      const receiptWhere = {
        receipt_date: { [Op.between]: [`${targetDate} 00:00:00`, `${targetDate} 23:59:59`] },
        status: { [Op.ne]: 'CANCELLED' },
      };
      // Include receipts created by either the sales rep OR driver (whichever collected)
      const sheetPersonIds = [...new Set([sheet.sales_rep_id, sheet.driver_id].filter(Boolean))];
      const orClauses = sheetPersonIds.length > 0
        ? [{ created_by: { [Op.in]: sheetPersonIds } }]
        : [];
      if (customerIds.length > 0) orClauses.push({ customer_id: { [Op.in]: customerIds } });
      if (orClauses.length > 0) receiptWhere[Op.or] = orClauses;
      const receipts = await Receipt.findAll({
        where: receiptWhere,
        include: [{ model: Customer, attributes: ['id', 'name'] }],
      });

      const receiptIds = receipts.map(r => r.id);
      const cheques = receiptIds.length > 0 ? await Cheque.findAll({
        where: { receipt_id: { [Op.in]: receiptIds }, status: { [Op.ne]: 'CANCELLED' } },
        include: [{ model: Receipt, attributes: ['id', 'customer_id'], include: [{ model: Customer, attributes: ['id', 'name'] }] }],
      }) : [];

      const daySale     = validInvoices.reduce((s, i) => s + parseFloat(i.total_amount || 0), 0);
      const cashTotal   = receipts.filter(r => r.payment_method === 'CASH').reduce((s, r) => s + parseFloat(r.amount || 0), 0);
      const chequeTotal = receipts.filter(r => r.payment_method === 'CHEQUE').reduce((s, r) => s + parseFloat(r.amount || 0), 0);
      const bankTotal   = receipts.filter(r => r.payment_method === 'BANK_TRANSFER').reduce((s, r) => s + parseFloat(r.amount || 0), 0);
      const outstanding = validInvoices.reduce((s, i) => s + parseFloat(i.balance_due || 0), 0);

      // Find receipts allocated to today's loading sheet invoices — exclude from credit calculations
      const todayInvoiceIds = new Set(validInvoices.map(i => i.id));
      const receiptIdsAllocatedToTodayInvoices = new Set();
      if (receiptIds.length > 0 && todayInvoiceIds.size > 0) {
        const { ReceiptAllocation } = req.db;
        const todayAllocations = await ReceiptAllocation.findAll({
          where: {
            receipt_id: { [Op.in]: receiptIds },
            invoice_id: { [Op.in]: [...todayInvoiceIds] },
          },
        });
        todayAllocations.forEach(a => receiptIdsAllocatedToTodayInvoices.add(a.receipt_id));
      }
      const creditReceipts = receipts.filter(r => !receiptIdsAllocatedToTodayInvoices.has(r.id));

      // Credit bill: old outstanding invoices for all sheet customers + credit receipt customers
      const creditReceiptCustomerIds = [...new Set(creditReceipts.map(r => r.customer_id))];
      const allCreditQueryCustomerIds = [...new Set([...customerIds, ...creditReceiptCustomerIds])];
      let creditBill = [];
      let creditInvoiceCustomerIds = [];
      if (allCreditQueryCustomerIds.length > 0) {
        const creditInvoices = await Invoice.findAll({
          where: {
            customer_id: { [Op.in]: allCreditQueryCustomerIds },
            status: { [Op.in]: ['POSTED', 'PARTIAL', 'DELIVERED', 'OVERDUE'] },
            [Op.or]: [
              { loading_sheet_id: null },
              { loading_sheet_id: { [Op.ne]: sheet.id } },
            ],
          },
          include: [{ model: Customer, attributes: ['id', 'name'] }],
          order: [['invoice_date', 'ASC']],
        });
        creditInvoiceCustomerIds = [...new Set(creditInvoices.map(inv => inv.customer_id))];
        creditBill = creditInvoices.map(inv => {
          // collected for display: all receipts from this customer today (any invoice)
          const collectedAll = receipts
            .filter(r => r.customer_id === inv.customer_id)
            .reduce((s, r) => s + parseFloat(r.amount || 0), 0);
          // collected for credit_collected metric: only receipts NOT allocated to today's invoices
          const collectedCredit = creditReceipts
            .filter(r => r.customer_id === inv.customer_id)
            .reduce((s, r) => s + parseFloat(r.amount || 0), 0);
          const invoiceTotal = parseFloat(inv.total_amount || 0);
          return {
            customer_name:  inv.Customer?.name,
            invoice_number: inv.invoice_number,
            invoice_total:  invoiceTotal,
            collected:      collectedAll,
            _creditCollected: collectedCredit,
            balance:        Math.max(0, invoiceTotal - collectedAll),
          };
        });
      }
      const creditCollected   = creditBill.reduce((s, c) => s + (c._creditCollected || 0), 0);
      const creditOutstanding = creditBill.reduce((s, c) => s + c.balance, 0);

      const inventory = (sheet.Lines || []).map(l => ({
        product_id:   l.product_id,
        product_name: l.Product?.name,
        short_code:   l.Product?.short_code || l.Product?.sku,
        case_size:    l.Product?.case_size,
        loaded:       parseFloat(l.loaded_quantity   || 0),
        sold:         parseFloat(l.sold_quantity      || 0),
        returned:     parseFloat(l.returned_quantity  || 0),
        damaged:      parseFloat(l.damaged_quantity   || 0),
        lost:         parseFloat(l.lost_quantity      || 0),
      }));

      // All loaded invoices (not just those with collections today)
      const allLoadedInvoices = (sheet.Invoices || [])
        .filter(i => ['POSTED', 'PAID', 'PARTIAL', 'DELIVERED'].includes(i.status))
        .map(inv => {
          const collected = receipts
            .filter(r => r.customer_id === inv.customer_id)
            .reduce((s, r) => s + parseFloat(r.amount || 0), 0);
          const invoiceTotal = parseFloat(inv.total_amount || 0);
          const paidAmount = parseFloat(inv.paid_amount || 0);
          const balanceDue = invoiceTotal - paidAmount;
          return {
            invoice_id: inv.id,
            invoice_number: inv.invoice_number,
            customer_name: inv.Customer?.name || '—',
            invoice_total: invoiceTotal,
            paid_amount: paidAmount,
            balance_due: balanceDue,
            today_collected: collected,
            status: inv.status,
          };
        });

      return {
        sheet_id: sheet.id, sheet_number: sheet.sheet_number, sheet_status: sheet.status,
        sales_rep: sheet.SalesRep, driver: sheet.Driver,
        route: sheet.Route, vehicle: sheet.Vehicle,
        day_sale: daySale, total_collected: cashTotal + chequeTotal + bankTotal,
        cash_total: cashTotal, cheque_total: chequeTotal, bank_total: bankTotal,
        outstanding, credit_bill: creditBill, loaded_invoices: allLoadedInvoices,
        credit_collected: creditCollected, credit_outstanding: creditOutstanding, inventory,
        cheques: cheques.map(ch => ({
          id: ch.id,
          cheque_number: ch.cheque_number,
          bank_name: ch.bank_name,
          cheque_date: ch.cheque_date,
          amount: parseFloat(ch.amount || 0),
          status: ch.status,
          customer_name: ch.Receipt?.Customer?.name || '—',
        })),
        bank_transfers: receipts
          .filter(r => r.payment_method === 'BANK_TRANSFER')
          .map(r => ({
            receipt_number: r.receipt_number,
            reference: r.reference || '—',
            amount: parseFloat(r.amount || 0),
            customer_name: r.Customer?.name || '—',
          })),
      };
    }));

    res.json({ date: targetDate, company: company ? { name: company.name, address: company.address, phone: company.phone } : null, sheets: result });
  } catch (err) { next(err); }
});

router.get('/aged-creditors', authorize('reports.finance'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const result = await sequelize.query(`
      SELECT
        s.id, s.name, s.code, s.credit_days,
        SUM(CASE WHEN DATEDIFF(CURDATE(), g.grn_date) <= 30
          THEN (g.total_amount - COALESCE(pa.paid, 0)) ELSE 0 END) AS current_amount,
        SUM(CASE WHEN DATEDIFF(CURDATE(), g.grn_date) BETWEEN 31 AND 60
          THEN (g.total_amount - COALESCE(pa.paid, 0)) ELSE 0 END) AS days_60,
        SUM(CASE WHEN DATEDIFF(CURDATE(), g.grn_date) BETWEEN 61 AND 90
          THEN (g.total_amount - COALESCE(pa.paid, 0)) ELSE 0 END) AS days_90,
        SUM(CASE WHEN DATEDIFF(CURDATE(), g.grn_date) > 90
          THEN (g.total_amount - COALESCE(pa.paid, 0)) ELSE 0 END) AS over_90,
        SUM(g.total_amount - COALESCE(pa.paid, 0))                  AS total_outstanding,
        COUNT(g.id)                                                  AS grn_count
      FROM suppliers s
      JOIN goods_received g ON g.supplier_id = s.id AND g.status = 'POSTED'
      LEFT JOIN (
        SELECT grn_id, SUM(allocated_amount) AS paid
        FROM payment_allocations
        GROUP BY grn_id
      ) pa ON pa.grn_id = g.id
      WHERE (g.total_amount - COALESCE(pa.paid, 0)) > 0.001
      GROUP BY s.id
      ORDER BY total_outstanding DESC
    `, { type: QueryTypes.SELECT });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/van-damage-loss', authorize('reports.inventory'), async (req, res, next) => {
  try {
    const { sequelize } = req.db;
    const { from, to } = req.query;
    const rows = await sequelize.query(`
      SELECT
        'LOADING_SHEET'                                             AS source,
        ls.sheet_date                                              AS date,
        ls.sheet_number                                            AS reference,
        COALESCE(driver.name, rep.name, '—')                      AS reported_by,
        p.name                                                     AS product_name,
        p.sku,
        w.name                                                     AS warehouse_name,
        lsl.loaded_quantity,
        lsl.damaged_quantity                                       AS damaged_quantity,
        lsl.lost_quantity                                          AS lost_quantity,
        lsl.damage_notes                                           AS notes,
        lsl.unit_cost,
        (lsl.damaged_quantity + lsl.lost_quantity) * lsl.unit_cost AS write_off_value
      FROM loading_sheet_lines lsl
      JOIN loading_sheets ls ON ls.id = lsl.sheet_id
      JOIN products p ON p.id = lsl.product_id
      JOIN warehouses w ON w.id = ls.warehouse_id
      LEFT JOIN users driver ON driver.id = ls.driver_id
      LEFT JOIN users rep    ON rep.id    = ls.sales_rep_id
      WHERE ls.status = 'CLOSED'
        AND (lsl.damaged_quantity > 0 OR lsl.lost_quantity > 0)
        ${from ? 'AND ls.sheet_date >= :from' : ''}
        ${to   ? 'AND ls.sheet_date <= :to'   : ''}

      UNION ALL

      SELECT
        'REPORTED'                  AS source,
        DATE(sm.created_at)         AS date,
        sm.source_type              AS reference,
        COALESCE(u.name, '—')       AS reported_by,
        p.name                      AS product_name,
        p.sku,
        w.name                      AS warehouse_name,
        NULL                        AS loaded_quantity,
        sm.quantity                 AS damaged_quantity,
        0                           AS lost_quantity,
        sm.notes                    AS notes,
        0                           AS unit_cost,
        0                           AS write_off_value
      FROM stock_movements sm
      JOIN products p ON p.id = sm.product_id
      JOIN warehouses w ON w.id = sm.warehouse_id
      LEFT JOIN users u ON u.id = sm.created_by
      WHERE sm.movement_type = 'OUT'
        AND sm.source_type IN ('DAMAGE', 'EXPIRED', 'OTHER')
        ${from ? 'AND DATE(sm.created_at) >= :from' : ''}
        ${to   ? 'AND DATE(sm.created_at) <= :to'   : ''}

      ORDER BY date DESC
    `, { type: QueryTypes.SELECT, replacements: { from, to } });

    const totalDamaged  = rows.reduce((s, r) => s + parseFloat(r.damaged_quantity || 0), 0);
    const totalLost     = rows.reduce((s, r) => s + parseFloat(r.lost_quantity    || 0), 0);
    const totalWriteOff = rows.reduce((s, r) => s + parseFloat(r.write_off_value  || 0), 0);
    res.json({ rows, summary: { totalDamaged, totalLost, totalWriteOff } });
  } catch (err) { next(err); }
});

module.exports = router;
