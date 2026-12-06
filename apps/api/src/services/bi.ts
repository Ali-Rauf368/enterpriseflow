import { one, q } from "../db/pool.js";
import { money } from "../lib/http.js";
import { balances } from "./ledger.js";

/** Revenue, expenses and profit per month for the last `months` months (oldest first, gaps filled with 0). */
export async function monthlyPnl(months = 12) {
  return q<{ month: string; revenue: number; expenses: number; profit: number }>(`
    WITH m AS (SELECT to_char(d, 'YYYY-MM') AS month FROM generate_series(date_trunc('month', CURRENT_DATE) - ($1::int - 1) * interval '1 month', date_trunc('month', CURRENT_DATE), interval '1 month') d),
    t AS (SELECT to_char(e.entry_date, 'YYYY-MM') AS month,
                 SUM(CASE WHEN a.type = 'revenue' THEN l.credit - l.debit ELSE 0 END) AS revenue,
                 SUM(CASE WHEN a.type = 'expense' THEN l.debit - l.credit ELSE 0 END) AS expenses
            FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
           GROUP BY 1)
    SELECT m.month, COALESCE(t.revenue,0) AS revenue, COALESCE(t.expenses,0) AS expenses, COALESCE(t.revenue,0) - COALESCE(t.expenses,0) AS profit
      FROM m LEFT JOIN t USING (month) ORDER BY m.month`, [months]);
}

/** Open receivables by days past due. */
export async function receivablesAging() {
  return q<{ bucket: string; amount: number; invoices: number }>(`
    WITH o AS (SELECT total - paid AS open, CURRENT_DATE - due_date AS late FROM invoices WHERE status IN ('issued','partial'))
    SELECT b.bucket, COALESCE(SUM(o.open),0) AS amount, COUNT(o.open)::int AS invoices
      FROM (VALUES (1,'Current'),(2,'1–30 days'),(3,'31–60 days'),(4,'61–90 days'),(5,'90+ days')) b(n, bucket)
      LEFT JOIN o ON b.n = CASE WHEN o.late <= 0 THEN 1 WHEN o.late <= 30 THEN 2 WHEN o.late <= 60 THEN 3 WHEN o.late <= 90 THEN 4 ELSE 5 END
     GROUP BY b.n, b.bucket ORDER BY b.n`);
}

export async function lowStock() {
  return q(`SELECT p.id, p.sku, p.name, p.reorder_level, COALESCE(SUM(s.quantity),0) AS on_hand
              FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id
             GROUP BY p.id HAVING COALESCE(SUM(s.quantity),0) <= p.reorder_level ORDER BY COALESCE(SUM(s.quantity),0) / NULLIF(p.reorder_level,0) NULLS FIRST, p.sku`);
}

/** Everything the executive dashboard shows, in one call. */
export async function overview() {
  const [pnl, aging, low, bal, inv, hc, topCustomers, topProducts, ar, mtd] = await Promise.all([
    monthlyPnl(12),
    receivablesAging(),
    lowStock(),
    balances(),
    one("SELECT COALESCE(SUM(s.quantity * p.unit_cost),0) AS value, COUNT(DISTINCT p.id)::int AS skus FROM stock_levels s JOIN products p ON p.id = s.product_id"),
    q("SELECT COALESCE(d.name,'Unassigned') AS department, COUNT(*)::int AS headcount, SUM(e.annual_salary) AS payroll FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.status <> 'terminated' GROUP BY 1 ORDER BY 2 DESC"),
    q(`SELECT c.id, c.name, SUM(i.total) AS revenue, COUNT(*)::int AS invoices FROM invoices i JOIN customers c ON c.id = i.customer_id
        WHERE i.status <> 'void' AND i.issue_date >= CURRENT_DATE - 365 GROUP BY c.id ORDER BY revenue DESC LIMIT 5`),
    q(`SELECT p.id, p.sku, p.name, SUM(l.quantity) AS units, SUM(l.quantity * l.unit_price) AS revenue, SUM(l.quantity * (l.unit_price - p.unit_cost)) AS margin
         FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id JOIN products p ON p.id = l.product_id
        WHERE i.status <> 'void' AND i.issue_date >= CURRENT_DATE - 365 GROUP BY p.id ORDER BY revenue DESC LIMIT 5`),
    one(`SELECT COALESCE(SUM(total - paid),0) AS open, COALESCE(SUM(total - paid) FILTER (WHERE due_date < CURRENT_DATE),0) AS overdue,
                COUNT(*) FILTER (WHERE due_date < CURRENT_DATE)::int AS overdue_count FROM invoices WHERE status IN ('issued','partial')`),
    // last month up to the same day, so a partial month is compared like for like
    one(`SELECT COALESCE(SUM(l.credit - l.debit),0) AS revenue FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id JOIN accounts a ON a.id = l.account_id
          WHERE a.type = 'revenue' AND e.entry_date >= date_trunc('month', CURRENT_DATE) - interval '1 month' AND e.entry_date <= CURRENT_DATE - interval '1 month'`),
  ]);
  const cur = pnl.at(-1)!, prev = pnl.at(-2)!;
  const ytd = pnl.filter((m) => m.month.slice(0, 4) === cur.month.slice(0, 4));
  const ytdRevenue = money(ytd.reduce((s, m) => s + m.revenue, 0)), ytdProfit = money(ytd.reduce((s, m) => s + m.profit, 0));
  const byCode = new Map(bal.map((r) => [r.code, r.balance]));
  const balance = (code: string) => byCode.get(code) ?? 0;
  return {
    kpis: {
      revenueThisMonth: cur.revenue, revenueLastMonth: prev.revenue,
      revenueLastMonthToDate: mtd.revenue,
      revenueChange: mtd.revenue ? (cur.revenue - mtd.revenue) / mtd.revenue : null,
      ytdRevenue, ytdProfit, ytdMargin: ytdRevenue ? ytdProfit / ytdRevenue : null,
      cash: balance("1000"), payables: balance("2000"),
      receivablesOpen: ar.open, receivablesOverdue: ar.overdue, overdueInvoices: ar.overdue_count,
      inventoryValue: inv.value, skus: inv.skus, lowStockItems: low.length,
      headcount: hc.reduce((s, d) => s + d.headcount, 0), annualPayroll: money(hc.reduce((s, d) => s + d.payroll, 0)),
    },
    pnl, aging, lowStock: low.slice(0, 8), headcount: hc, topCustomers, topProducts,
  };
}
