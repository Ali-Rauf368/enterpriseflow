import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, q } from "../db/pool.js";
import { requirePerm } from "../lib/auth.js";
import { conflict, notFound } from "../lib/http.js";
import { change, idOf, positiveId } from "../lib/route.js";
import { balances, EXPENSE_ACCOUNTS, postEntry } from "../services/ledger.js";
import { createInvoice, recordPayment, submitExpense } from "../services/finance.js";
import { itemsSchema } from "./crm.js";

const range = z.object({ from: z.string().date().optional(), to: z.string().date().optional() });

export default async function financeRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePerm("finance.read") }, write = { preHandler: requirePerm("finance.write") };

  app.get("/api/finance/accounts", read, async (req) => ({ accounts: await balances(req.ctx!.companyId), expenseAccounts: EXPENSE_ACCOUNTS }));

  app.get("/api/finance/journal", read, async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return { entries: await q(`
      SELECT e.*, json_agg(json_build_object('code', a.code, 'name', a.name, 'debit', l.debit, 'credit', l.credit) ORDER BY l.id) AS lines
        FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id
       WHERE e.company_id = $1 GROUP BY e.id ORDER BY e.entry_date DESC, e.id DESC LIMIT $2`, [req.ctx!.companyId, limit]) };
  });
  app.post("/api/finance/journal", { preHandler: requirePerm("finance.post") }, async (req, reply) => {
    const b = z.object({ memo: z.string().min(1).max(300), date: z.string().date().optional(),
      lines: z.array(z.object({ account: z.string(), debit: z.number().min(0).optional(), credit: z.number().min(0).optional() })).min(2).max(50) }).parse(req.body);
    const id = await change(req, "journal.post", (c, a) => postEntry(c, a.companyId, { ...b, by: a.email }), (id) => `JE-${id}`, { memo: b.memo });
    return reply.code(201).send({ id });
  });

  /** Trial balance, profit & loss and balance sheet, all derived from the ledger. */
  app.get("/api/finance/reports", read, async (req) => {
    const r = range.parse(req.query), cid = req.ctx!.companyId;
    const all = await balances(cid, { to: r.to });
    const period = r.from || r.to ? await balances(cid, r) : all;
    const sum = (rows: typeof all, type: string) => rows.filter((a) => a.type === type).reduce((s, a) => s + a.balance, 0);
    const revenue = sum(period, "revenue"), expenses = sum(period, "expense");
    const retained = sum(all, "revenue") - sum(all, "expense");
    return {
      trialBalance: { rows: all, debits: all.reduce((s, a) => s + a.debit, 0), credits: all.reduce((s, a) => s + a.credit, 0) },
      profitAndLoss: { revenue: period.filter((a) => a.type === "revenue"), expenses: period.filter((a) => a.type === "expense"), totalRevenue: revenue, totalExpenses: expenses, netIncome: revenue - expenses },
      balanceSheet: { assets: all.filter((a) => a.type === "asset"), liabilities: all.filter((a) => a.type === "liability"), equity: all.filter((a) => a.type === "equity"),
        totalAssets: sum(all, "asset"), totalLiabilities: sum(all, "liability"), totalEquity: sum(all, "equity") + retained, retainedEarnings: retained },
    };
  });

  // ── tax rates ──
  app.get("/api/finance/tax-rates", read, async (req) => ({ taxRates: await q("SELECT * FROM tax_rates WHERE company_id = $1 ORDER BY is_default DESC, name", [req.ctx!.companyId]) }));
  const taxBody = z.object({ name: z.string().min(1).max(60), rate: z.number().min(0).max(0.99), isDefault: z.boolean().default(false), active: z.boolean().default(true) });
  app.post("/api/finance/tax-rates", { preHandler: requirePerm("finance.settings") }, async (req, reply) => {
    const b = taxBody.parse(req.body);
    return reply.code(201).send(await change(req, "tax_rate.create", async (c, a) => {
      if (await one("SELECT 1 FROM tax_rates WHERE company_id = $1 AND name = $2", [a.companyId, b.name], c)) throw conflict("A tax rate with that name exists");
      if (b.isDefault) await q("UPDATE tax_rates SET is_default = false WHERE company_id = $1", [a.companyId], c);
      return one("INSERT INTO tax_rates (company_id, name, rate, is_default, active) VALUES ($1,$2,$3,$4,$5) RETURNING *", [a.companyId, b.name, b.rate, b.isDefault && b.active, b.active], c);
    }, b.name, b));
  });
  app.put("/api/finance/tax-rates/:id", { preHandler: requirePerm("finance.settings") }, async (req) => {
    const id = idOf(req);
    const b = taxBody.parse(req.body);
    return change(req, "tax_rate.update", async (c, a) => {
      if (b.isDefault) await q("UPDATE tax_rates SET is_default = false WHERE company_id = $1", [a.companyId], c);
      // rates already used on documents were copied onto them, so changing the rate never alters past invoices
      const r = await one("UPDATE tax_rates SET name = $3, rate = $4, is_default = $5, active = $6 WHERE company_id = $1 AND id = $2 RETURNING *", [a.companyId, id, b.name, b.rate, b.isDefault && b.active, b.active], c);
      if (!r) throw notFound("Tax rate not found");
      return r;
    }, `tax_rate:${id}`, b);
  });

  // ── invoices ──
  app.get("/api/finance/invoices", read, async (req) => {
    const { status, customerId } = z.object({ status: z.enum(["issued", "partial", "paid", "void", "open", "overdue"]).optional(), customerId: z.coerce.number().int().optional() }).parse(req.query);
    const cond = status === "open" ? "i.status IN ('issued','partial')" : status === "overdue" ? "i.status IN ('issued','partial') AND i.due_date < CURRENT_DATE" : status ? "i.status = $2::text" : "($2::text IS NULL)";
    return { invoices: await q(`SELECT i.*, c.name AS customer, p.code AS project, (i.status IN ('issued','partial') AND i.due_date < CURRENT_DATE) AS overdue
      FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN projects p ON p.id = i.project_id
     WHERE i.company_id = $1 AND ${cond} AND ($3::int IS NULL OR i.customer_id = $3) ORDER BY i.issue_date DESC, i.id DESC LIMIT 300`,
      [req.ctx!.companyId, status && !["open", "overdue"].includes(status) ? status : null, customerId ?? null]) };
  });
  app.get("/api/finance/invoices/:id", read, async (req) => {
    const id = idOf(req), cid = req.ctx!.companyId;
    const inv = await one("SELECT i.*, c.name AS customer, c.email AS customer_email FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.company_id = $1 AND i.id = $2", [cid, id]);
    if (!inv) throw notFound("Invoice not found");
    return { ...inv, items: await q("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [id]), payments: await q("SELECT * FROM payments WHERE invoice_id = $1 ORDER BY id", [id]) };
  });
  app.post("/api/finance/invoices", write, async (req, reply) => {
    const b = z.object({ customerId: positiveId, dueDays: z.number().int().min(0).max(365).optional(), warehouseId: positiveId.optional(), projectId: positiveId.optional(), lines: itemsSchema }).parse(req.body);
    return reply.code(201).send(await change(req, "invoice.create", (c, a) => createInvoice(c, a, b), (r) => r.number));
  });
  app.post("/api/finance/invoices/:id/payments", write, async (req, reply) => {
    const id = idOf(req);
    const b = z.object({ amount: z.number().positive().max(1e10), date: z.string().date().optional(), method: z.enum(["bank_transfer", "card", "cash", "check"]).default("bank_transfer") }).parse(req.body);
    return reply.code(201).send(await change(req, "invoice.payment", (c, a) => recordPayment(c, a, id, b.amount, b.date, b.method), `invoice:${id}`, { amount: b.amount }));
  });

  // ── expenses ──
  app.get("/api/finance/expenses", read, async (req) => ({ expenses: await q(`
    SELECT e.*, a.name AS account, s.name AS supplier, p.code AS project FROM expenses e JOIN accounts a ON a.company_id = e.company_id AND a.code = e.account_code
      LEFT JOIN suppliers s ON s.id = e.supplier_id LEFT JOIN projects p ON p.id = e.project_id WHERE e.company_id = $1 ORDER BY e.incurred_on DESC, e.id DESC LIMIT 300`, [req.ctx!.companyId]) }));
  app.post("/api/finance/expenses", write, async (req, reply) => {
    const b = z.object({ accountCode: z.string(), description: z.string().min(1).max(300), amount: z.number().positive().max(1e9), incurredOn: z.string().date().optional(), supplierId: positiveId.optional(), projectId: positiveId.optional() }).parse(req.body);
    return reply.code(201).send(await change(req, "expense.submit", (c, a) => submitExpense(c, a, b), (r) => `expense:${r.id}`, { amount: b.amount }));
  });
}
