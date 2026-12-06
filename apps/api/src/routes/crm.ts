import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, q } from "../db/pool.js";
import { requirePerm } from "../lib/auth.js";
import { conflict, notFound, owned } from "../lib/http.js";
import { change, idOf, positiveId } from "../lib/route.js";
import { convertLead, createQuotation, moveOpportunity, STAGES, STAGE_PROBABILITY, transitionQuotation } from "../services/crm.js";

const item = z.object({ productId: positiveId.optional(), description: z.string().min(1).max(300).optional(), quantity: z.number().positive(), unitPrice: z.number().min(0).optional(), taxRateId: positiveId.nullable().optional() });
export const itemsSchema = z.array(item).min(1).max(100);

export default async function crmRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePerm("crm.read") }, write = { preHandler: requirePerm("crm.write") };

  // ── customers ──
  app.get("/api/crm/customers", read, async (req) => ({ customers: await q(`
    SELECT c.*, COALESCE(SUM(i.total - i.paid) FILTER (WHERE i.status IN ('issued','partial')),0) AS open_balance, COUNT(i.id)::int AS invoices,
           COALESCE(SUM(i.total) FILTER (WHERE i.status <> 'void'),0) AS lifetime_value,
           (SELECT COUNT(*)::int FROM opportunities o WHERE o.customer_id = c.id AND o.stage NOT IN ('won','lost')) AS open_deals
      FROM customers c LEFT JOIN invoices i ON i.customer_id = c.id WHERE c.company_id = $1 GROUP BY c.id ORDER BY c.name`, [req.ctx!.companyId]) }));
  app.post("/api/crm/customers", write, async (req, reply) => {
    const b = z.object({ name: z.string().min(1).max(200), email: z.string().email().optional(), phone: z.string().max(40).optional() }).parse(req.body);
    return reply.code(201).send(await change(req, "customer.create", (c, a) => one("INSERT INTO customers (company_id, name, email, phone) VALUES ($1,$2,$3,$4) RETURNING *", [a.companyId, b.name, b.email ?? null, b.phone ?? null], c), b.name));
  });
  app.get("/api/crm/customers/:id", read, async (req) => {
    const id = idOf(req), cid = req.ctx!.companyId;
    const customer = await one("SELECT * FROM customers WHERE company_id = $1 AND id = $2", [cid, id]);
    if (!customer) throw notFound("Customer not found");
    const [opportunities, quotations, invoices, activities] = await Promise.all([
      q("SELECT * FROM opportunities WHERE company_id = $1 AND customer_id = $2 ORDER BY created_at DESC", [cid, id]),
      q("SELECT * FROM quotations WHERE company_id = $1 AND customer_id = $2 ORDER BY id DESC", [cid, id]),
      q("SELECT id, number, issue_date, due_date, status, total, paid FROM invoices WHERE company_id = $1 AND customer_id = $2 ORDER BY id DESC LIMIT 50", [cid, id]),
      q("SELECT a.*, u.name AS owner FROM sales_activities a LEFT JOIN users u ON u.id = a.owner_id WHERE a.company_id = $1 AND a.customer_id = $2 ORDER BY COALESCE(a.done_at, a.due_at, a.created_at) DESC LIMIT 50", [cid, id]),
    ]);
    return { ...customer, opportunities, quotations, invoices, activities };
  });

  // ── leads ──
  app.get("/api/crm/leads", read, async (req) => ({ leads: await q(`SELECT l.*, u.name AS owner FROM leads l LEFT JOIN users u ON u.id = l.owner_id WHERE l.company_id = $1
    ORDER BY (l.status IN ('converted','disqualified')), l.created_at DESC`, [req.ctx!.companyId]) }));
  const lead = z.object({ name: z.string().min(1).max(200), organization: z.string().max(200).default(""), email: z.string().email().optional(),
    source: z.enum(["website", "referral", "event", "outbound", "partner", "other"]).default("other"), estimatedValue: z.number().min(0).default(0) });
  app.post("/api/crm/leads", write, async (req, reply) => {
    const b = lead.parse(req.body);
    return reply.code(201).send(await change(req, "lead.create", (c, a) => one("INSERT INTO leads (company_id, name, organization, email, source, estimated_value, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [a.companyId, b.name, b.organization, b.email ?? null, b.source, b.estimatedValue, a.userId], c), b.name));
  });
  app.patch("/api/crm/leads/:id", write, async (req) => {
    const id = idOf(req);
    const b = z.object({ status: z.enum(["new", "contacted", "qualified", "disqualified"]) }).parse(req.body);
    return change(req, "lead.update", async (c, a) => {
      const l = await owned(c, "leads", a.companyId, id, "Lead", true);
      if (l.status === "converted") throw conflict("Lead is already converted");
      return one("UPDATE leads SET status = $3 WHERE company_id = $1 AND id = $2 RETURNING *", [a.companyId, id, b.status], c);
    }, `lead:${id}`, b);
  });
  app.post("/api/crm/leads/:id/convert", write, async (req, reply) => {
    const id = idOf(req);
    const b = z.object({ opportunityName: z.string().min(1).max(200).optional() }).parse(req.body);
    return reply.code(201).send(await change(req, "lead.convert", (c, a) => convertLead(c, a, id, b), `lead:${id}`));
  });

  // ── opportunities ──
  app.get("/api/crm/opportunities", read, async (req) => ({ stages: STAGES, probabilities: STAGE_PROBABILITY, opportunities: await q(`
    SELECT o.*, c.name AS customer, u.name AS owner,
           (SELECT MIN(due_at) FROM sales_activities a WHERE a.opportunity_id = o.id AND a.done_at IS NULL) AS next_activity
      FROM opportunities o JOIN customers c ON c.id = o.customer_id LEFT JOIN users u ON u.id = o.owner_id
     WHERE o.company_id = $1 AND (o.closed_at IS NULL OR o.closed_at > now() - interval '120 days') ORDER BY o.expected_close NULLS LAST, o.id`, [req.ctx!.companyId]) }));
  app.post("/api/crm/opportunities", write, async (req, reply) => {
    const b = z.object({ customerId: positiveId, name: z.string().min(1).max(200), amount: z.number().min(0), expectedClose: z.string().date().optional(), stage: z.enum(STAGES).default("prospecting") }).parse(req.body);
    return reply.code(201).send(await change(req, "opportunity.create", async (c, a) => {
      await owned(c, "customers", a.companyId, b.customerId, "Customer");
      return one("INSERT INTO opportunities (company_id, customer_id, name, amount, expected_close, stage, probability, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
        [a.companyId, b.customerId, b.name, b.amount, b.expectedClose ?? null, b.stage, STAGE_PROBABILITY[b.stage], a.userId], c);
    }, b.name));
  });
  app.post("/api/crm/opportunities/:id/stage", write, async (req) => {
    const id = idOf(req);
    const b = z.object({ stage: z.enum(STAGES), probability: z.number().min(0).max(1).optional(), lostReason: z.string().max(300).optional() }).parse(req.body);
    return change(req, "opportunity.stage", (c, a) => moveOpportunity(c, a, id, b.stage, b), `opportunity:${id}`, b);
  });

  // ── activities ──
  app.get("/api/crm/activities", read, async (req) => {
    const { open } = z.object({ open: z.coerce.boolean().optional() }).parse(req.query);
    return { activities: await q(`SELECT a.*, u.name AS owner, c.name AS customer, o.name AS opportunity, l.name AS lead
      FROM sales_activities a LEFT JOIN users u ON u.id = a.owner_id LEFT JOIN customers c ON c.id = a.customer_id LEFT JOIN opportunities o ON o.id = a.opportunity_id LEFT JOIN leads l ON l.id = a.lead_id
     WHERE a.company_id = $1 AND ($2::boolean IS NOT TRUE OR a.done_at IS NULL) ORDER BY a.done_at IS NOT NULL, COALESCE(a.due_at, a.created_at) LIMIT 300`, [req.ctx!.companyId, open ?? null]) };
  });
  app.post("/api/crm/activities", write, async (req, reply) => {
    const b = z.object({ kind: z.enum(["call", "email", "meeting", "note", "task"]), subject: z.string().min(1).max(200), notes: z.string().max(4000).default(""), dueAt: z.string().datetime({ offset: true }).optional(),
      done: z.boolean().default(false), leadId: positiveId.optional(), opportunityId: positiveId.optional(), customerId: positiveId.optional() }).parse(req.body);
    return reply.code(201).send(await change(req, "activity.create", async (c, a) => {
      let customerId = b.customerId;
      if (b.leadId) await owned(c, "leads", a.companyId, b.leadId, "Lead");
      if (b.opportunityId) customerId ??= (await owned(c, "opportunities", a.companyId, b.opportunityId, "Opportunity")).customer_id;
      if (customerId) await owned(c, "customers", a.companyId, customerId, "Customer");
      return one(`INSERT INTO sales_activities (company_id, kind, subject, notes, due_at, done_at, lead_id, opportunity_id, customer_id, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [a.companyId, b.kind, b.subject, b.notes, b.dueAt ?? null, b.done ? new Date() : null, b.leadId ?? null, b.opportunityId ?? null, customerId ?? null, a.userId], c);
    }, b.subject));
  });
  app.post("/api/crm/activities/:id/done", write, async (req) => {
    const id = idOf(req);
    const r = await one("UPDATE sales_activities SET done_at = now() WHERE company_id = $1 AND id = $2 AND done_at IS NULL RETURNING id", [req.ctx!.companyId, id]);
    if (!r) throw notFound("Open activity not found");
    return { ok: true };
  });

  // ── quotations ──
  app.get("/api/crm/quotations", read, async (req) => ({ quotations: await q(`SELECT qt.*, c.name AS customer, o.name AS opportunity, i.number AS invoice_number
    FROM quotations qt JOIN customers c ON c.id = qt.customer_id LEFT JOIN opportunities o ON o.id = qt.opportunity_id LEFT JOIN invoices i ON i.id = qt.invoice_id
   WHERE qt.company_id = $1 ORDER BY qt.id DESC LIMIT 300`, [req.ctx!.companyId]) }));
  app.get("/api/crm/quotations/:id", read, async (req) => {
    const id = idOf(req), cid = req.ctx!.companyId;
    const qt = await one("SELECT qt.*, c.name AS customer, w.code AS warehouse FROM quotations qt JOIN customers c ON c.id = qt.customer_id LEFT JOIN warehouses w ON w.id = qt.warehouse_id WHERE qt.company_id = $1 AND qt.id = $2", [cid, id]);
    if (!qt) throw notFound("Quotation not found");
    return { ...qt, items: await q("SELECT * FROM quotation_items WHERE quotation_id = $1 ORDER BY id", [id]),
      reservations: await q("SELECT r.*, p.sku FROM stock_reservations r JOIN products p ON p.id = r.product_id WHERE r.quotation_id = $1 ORDER BY r.id", [id]) };
  });
  app.post("/api/crm/quotations", write, async (req, reply) => {
    const b = z.object({ customerId: positiveId, opportunityId: positiveId.optional(), warehouseId: positiveId.optional(), validDays: z.number().int().min(1).max(365).optional(), lines: itemsSchema }).parse(req.body);
    return reply.code(201).send(await change(req, "quotation.create", (c, a) => createQuotation(c, a, b), (r) => r.number));
  });
  app.post("/api/crm/quotations/:id/:action", write, async (req) => {
    const { id, action } = z.object({ id: z.coerce.number().int().positive(), action: z.enum(["send", "accept", "reject", "convert"]) }).parse(req.params);
    const b = z.object({ dueDays: z.number().int().min(0).max(365).optional() }).parse(req.body ?? {});
    return change(req, `quotation.${action}`, (c, a) => transitionQuotation(c, a, id, action, b), `quotation:${id}`);
  });
}
