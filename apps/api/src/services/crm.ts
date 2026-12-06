import type pg from "pg";
import { one, q } from "../db/pool.js";
import { badRequest, conflict, owned } from "../lib/http.js";
import type { Actor } from "../lib/auth.js";
import { createInvoice, resolveItems, type ItemInput } from "./finance.js";
import { releaseReservations, reserveStock } from "./inventory.js";
import { nextNumber } from "./numbering.js";

export const STAGES = ["prospecting", "qualification", "proposal", "negotiation", "won", "lost"] as const;
export type Stage = (typeof STAGES)[number];
/** Default win probability per stage, used for the weighted pipeline. */
export const STAGE_PROBABILITY: Record<Stage, number> = { prospecting: 0.1, qualification: 0.25, proposal: 0.5, negotiation: 0.75, won: 1, lost: 0 };

/** Turns a qualified lead into a customer, optionally opening an opportunity for its estimated value. */
export async function convertLead(c: pg.PoolClient, actor: Actor, leadId: number, opts: { opportunityName?: string } = {}) {
  const lead = await owned(c, "leads", actor.companyId, leadId, "Lead", true);
  if (lead.status === "converted") throw conflict("Lead is already converted");
  if (lead.status === "disqualified") throw conflict("A disqualified lead can't be converted");
  const customer = await one("INSERT INTO customers (company_id, name, email) VALUES ($1,$2,$3) RETURNING id", [actor.companyId, lead.organization || lead.name, lead.email], c);
  await q("UPDATE leads SET status = 'converted', customer_id = $3 WHERE company_id = $1 AND id = $2", [actor.companyId, leadId, customer.id], c);
  let opportunityId: number | null = null;
  if (opts.opportunityName) {
    const o = await one("INSERT INTO opportunities (company_id, customer_id, lead_id, name, amount, stage, probability, owner_id) VALUES ($1,$2,$3,$4,$5,'qualification',$6,$7) RETURNING id",
      [actor.companyId, customer.id, leadId, opts.opportunityName, lead.estimated_value, STAGE_PROBABILITY.qualification, lead.owner_id ?? actor.userId], c);
    opportunityId = o.id;
  }
  return { customerId: customer.id as number, opportunityId };
}

/** Moves an opportunity; won/lost close it. Probability follows the stage unless given. */
export async function moveOpportunity(c: pg.PoolClient, actor: Actor, id: number, stage: Stage, opts: { probability?: number; lostReason?: string } = {}) {
  const o = await owned(c, "opportunities", actor.companyId, id, "Opportunity", true);
  if ((o.stage === "won" || o.stage === "lost") && stage !== o.stage) throw conflict(`Opportunity is already ${o.stage}`);
  if (stage === "lost" && !opts.lostReason) throw badRequest("Say why the opportunity was lost");
  return one(`UPDATE opportunities SET stage = $3, probability = $4, closed_at = CASE WHEN $3 IN ('won','lost') THEN COALESCE(closed_at, now()) END, lost_reason = $5
               WHERE company_id = $1 AND id = $2 RETURNING *`, [actor.companyId, id, stage, opts.probability ?? STAGE_PROBABILITY[stage], opts.lostReason ?? null], c);
}

export interface QuotationInput { customerId: number; opportunityId?: number; warehouseId?: number; validDays?: number; lines: ItemInput[] }

export async function createQuotation(c: pg.PoolClient, actor: Actor, qt: QuotationInput) {
  await owned(c, "customers", actor.companyId, qt.customerId, "Customer");
  if (qt.opportunityId) {
    const o = await owned(c, "opportunities", actor.companyId, qt.opportunityId, "Opportunity");
    if (o.customer_id !== qt.customerId) throw badRequest("The opportunity belongs to another customer");
  }
  const { items, subtotal, tax, total } = await resolveItems(c, actor.companyId, qt.lines);
  if (items.some((i) => i.productId)) {
    if (!qt.warehouseId) throw badRequest("warehouseId is required to quote products");
    await owned(c, "warehouses", actor.companyId, qt.warehouseId, "Warehouse");
  }
  const number = await nextNumber(c, "quotations", actor.companyId, "QT");
  const row = await one(`INSERT INTO quotations (company_id, number, customer_id, opportunity_id, warehouse_id, valid_until, subtotal, tax, total, created_by)
                         VALUES ($1,$2,$3,$4,$5,CURRENT_DATE + $6::int,$7,$8,$9,$10) RETURNING id, valid_until`,
    [actor.companyId, number, qt.customerId, qt.opportunityId ?? null, qt.warehouseId ?? null, qt.validDays ?? 30, subtotal, tax, total, actor.email], c);
  for (const i of items) await q("INSERT INTO quotation_items (company_id, quotation_id, product_id, description, quantity, unit_price, tax_rate_id, tax_rate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    [actor.companyId, row.id, i.productId, i.description, i.quantity, i.unitPrice, i.taxRateId, i.taxRate], c);
  if (qt.opportunityId) await q("UPDATE opportunities SET stage = 'proposal', probability = GREATEST(probability, $3) WHERE company_id = $1 AND id = $2 AND stage IN ('prospecting','qualification')", [actor.companyId, qt.opportunityId, STAGE_PROBABILITY.proposal], c);
  return { id: row.id as number, number, subtotal, tax, total, validUntil: row.valid_until as string };
}

/**
 * Quotation lifecycle: draft → sent → accepted → converted (to an invoice), or rejected/expired.
 * Accepting reserves the quoted stock until the quotation's validity ends.
 */
export async function transitionQuotation(c: pg.PoolClient, actor: Actor, id: number, action: "send" | "accept" | "reject" | "convert", opts: { dueDays?: number } = {}) {
  const qt = await owned(c, "quotations", actor.companyId, id, "Quotation", true);
  const expired = qt.valid_until < new Date().toISOString().slice(0, 10);
  const allowed: Record<typeof action, string[]> = { send: ["draft"], accept: ["draft", "sent"], reject: ["draft", "sent", "accepted"], convert: ["accepted"] };
  if (!allowed[action].includes(qt.status)) throw conflict(`Can't ${action} a quotation that is ${qt.status}`);
  if (expired && action !== "reject") throw conflict(`Quotation expired on ${qt.valid_until}`);

  if (action === "send") await q("UPDATE quotations SET status = 'sent' WHERE id = $1", [id], c);
  if (action === "accept") {
    const items = await q("SELECT * FROM quotation_items WHERE quotation_id = $1 AND product_id IS NOT NULL", [id], c);
    for (const i of items) await reserveStock(c, actor.companyId, id, i.product_id, qt.warehouse_id, i.quantity, `${qt.valid_until}T23:59:59Z`);
    await q("UPDATE quotations SET status = 'accepted' WHERE id = $1", [id], c);
    if (qt.opportunity_id) await q("UPDATE opportunities SET stage = 'negotiation', probability = GREATEST(probability, $2) WHERE id = $1 AND stage NOT IN ('won','lost')", [qt.opportunity_id, STAGE_PROBABILITY.negotiation], c);
  }
  if (action === "reject") {
    await releaseReservations(c, actor.companyId, id);
    await q("UPDATE quotations SET status = 'rejected' WHERE id = $1", [id], c);
  }
  if (action === "convert") {
    const items = await q("SELECT * FROM quotation_items WHERE quotation_id = $1 ORDER BY id", [id], c);
    const inv = await createInvoice(c, actor, {
      customerId: qt.customer_id, warehouseId: qt.warehouse_id ?? undefined, dueDays: opts.dueDays,
      lines: items.map((i) => ({ productId: i.product_id ?? undefined, description: i.description, quantity: i.quantity, unitPrice: i.unit_price, taxRateId: i.tax_rate_id })),
    }, { quotationId: id });
    await q("UPDATE quotations SET status = 'converted', invoice_id = $2 WHERE id = $1", [id, inv.id], c);
    if (qt.opportunity_id) await q("UPDATE opportunities SET stage = 'won', probability = 1, closed_at = now() WHERE id = $1 AND stage NOT IN ('won','lost')", [qt.opportunity_id], c);
    return { status: "converted", invoice: inv };
  }
  return { status: (await one("SELECT status FROM quotations WHERE id = $1", [id], c))!.status };
}
