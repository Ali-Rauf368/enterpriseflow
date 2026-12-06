import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, q, tx } from "../db/pool.js";
import { requireRole } from "../lib/auth.js";
import { audit } from "../lib/audit.js";
import { notFound } from "../lib/http.js";
import { balances, postEntry } from "../services/ledger.js";
import { createInvoice, recordPayment } from "../services/finance.js";

const id = z.object({ id: z.coerce.number().int().positive() });
const amount = z.number().positive().max(1e10);
const range = z.object({ from: z.string().date().optional(), to: z.string().date().optional() });

export default async function financeRoutes(app: FastifyInstance) {
  const read = { preHandler: requireRole("viewer") }, staff = { preHandler: requireRole("staff") }, manager = { preHandler: requireRole("manager") };

  app.get("/api/finance/accounts", read, async () => ({ accounts: await balances() }));

  app.get("/api/finance/journal", read, async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return { entries: await q(`
      SELECT e.*, json_agg(json_build_object('code', a.code, 'name', a.name, 'debit', l.debit, 'credit', l.credit) ORDER BY l.id) AS lines
        FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id JOIN accounts a ON a.id = l.account_id
       GROUP BY e.id ORDER BY e.entry_date DESC, e.id DESC LIMIT $1`, [limit]) };
  });
  app.post("/api/finance/journal", manager, async (req, reply) => {
    const b = z.object({ memo: z.string().min(1).max(300), date: z.string().date().optional(),
      lines: z.array(z.object({ account: z.string(), debit: z.number().min(0).optional(), credit: z.number().min(0).optional() })).min(2).max(50) }).parse(req.body);
    const entryId = await tx((c) => postEntry(c, { ...b, by: req.user!.email }));
    await audit(req.user!.email, "journal.post", `JE-${entryId}`, { memo: b.memo }, req.ip);
    return reply.code(201).send({ id: entryId });
  });

  /** Trial balance, profit & loss and balance sheet, all derived from the ledger. */
  app.get("/api/finance/reports", read, async (req) => {
    const r = range.parse(req.query);
    const all = await balances(undefined, { to: r.to });
    const period = r.from || r.to ? await balances(undefined, r) : all;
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

  // ── customers & invoices ──
  app.get("/api/finance/customers", read, async () => ({ customers: await q(`
    SELECT c.*, COALESCE(SUM(i.total - i.paid) FILTER (WHERE i.status IN ('issued','partial')),0) AS open_balance, COUNT(i.id)::int AS invoices
      FROM customers c LEFT JOIN invoices i ON i.customer_id = c.id GROUP BY c.id ORDER BY c.name`) }));
  app.post("/api/finance/customers", staff, async (req, reply) => {
    const b = z.object({ name: z.string().min(1).max(200), email: z.string().email().optional() }).parse(req.body);
    return reply.code(201).send(await one("INSERT INTO customers (name, email) VALUES ($1,$2) RETURNING *", [b.name, b.email ?? null]));
  });

  app.get("/api/finance/invoices", read, async (req) => {
    const { status } = z.object({ status: z.enum(["issued", "partial", "paid", "void", "open", "overdue"]).optional() }).parse(req.query);
    const where = status === "open" ? "i.status IN ('issued','partial')" : status === "overdue" ? "i.status IN ('issued','partial') AND i.due_date < CURRENT_DATE" : status ? "i.status = $1" : "TRUE";
    return { invoices: await q(`SELECT i.*, c.name AS customer, (i.status IN ('issued','partial') AND i.due_date < CURRENT_DATE) AS overdue
      FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE ${where} ORDER BY i.issue_date DESC, i.id DESC LIMIT 300`, status && !["open", "overdue"].includes(status) ? [status] : []) };
  });
  app.get("/api/finance/invoices/:id", read, async (req) => {
    const { id: invId } = id.parse(req.params);
    const inv = await one("SELECT i.*, c.name AS customer, c.email AS customer_email FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.id = $1", [invId]);
    if (!inv) throw notFound("Invoice not found");
    return { ...inv, lines: await q("SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY id", [invId]), payments: await q("SELECT * FROM payments WHERE invoice_id = $1 ORDER BY id", [invId]) };
  });
  app.post("/api/finance/invoices", staff, async (req, reply) => {
    const b = z.object({
      customerId: z.number().int().positive(), dueDays: z.number().int().min(0).max(365).optional(), warehouseId: z.number().int().positive().optional(),
      lines: z.array(z.object({ productId: z.number().int().positive().optional(), description: z.string().min(1).max(300).optional(), quantity: z.number().positive(), unitPrice: z.number().min(0).optional() })).min(1).max(100),
    }).parse(req.body);
    const inv = await tx((c) => createInvoice(c, b, req.user!.email));
    await audit(req.user!.email, "invoice.create", inv.number, { total: inv.total }, req.ip);
    return reply.code(201).send(inv);
  });
  app.post("/api/finance/invoices/:id/payments", staff, async (req, reply) => {
    const { id: invId } = id.parse(req.params);
    const b = z.object({ amount, date: z.string().date().optional() }).parse(req.body);
    const r = await tx((c) => recordPayment(c, invId, b.amount, req.user!.email, b.date));
    await audit(req.user!.email, "invoice.payment", `invoice:${invId}`, { amount: b.amount }, req.ip);
    return reply.code(201).send(r);
  });
}
