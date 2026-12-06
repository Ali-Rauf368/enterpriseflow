import type pg from "pg";
import { one, q } from "../db/pool.js";
import { conflict, forbidden, notFound } from "./http.js";
import { notifyRole, notifyUsers } from "./notify.js";
import type { Actor } from "./auth.js";

export type EntityType = "purchase_order" | "expense" | "leave_request";
export const ENTITY_TYPES: EntityType[] = ["purchase_order", "expense", "leave_request"];

/** What a module does when its document is finally approved or rejected. Runs in the deciding transaction. */
interface Handler {
  onApproved(c: pg.PoolClient, actor: Actor, entityId: number): Promise<void>;
  onRejected(c: pg.PoolClient, actor: Actor, entityId: number): Promise<void>;
  link: (entityId: number) => string;
}
const handlers = new Map<EntityType, Handler>();
export const registerApprovalHandler = (t: EntityType, h: Handler) => handlers.set(t, h);
const handler = (t: string) => { const h = handlers.get(t as EntityType); if (!h) throw new Error(`No approval handler for ${t}`); return h; };

export interface HistoryItem { step: number; name: string; by: string; userId: number; decision: "approved" | "rejected" | "auto"; comment?: string; at: string }

/**
 * Starts approval for a document. The active workflow with the highest min_amount not above
 * the amount applies. Without one, the document is approved straight away (and that is recorded).
 */
export async function startApproval(c: pg.PoolClient, actor: Actor, a: { entityType: EntityType; entityId: number; amount: number; title: string }) {
  const wf = await one(`SELECT w.id, w.name, (SELECT json_agg(s ORDER BY s.step_order) FROM workflow_steps s WHERE s.workflow_id = w.id) AS steps
                          FROM approval_workflows w WHERE w.company_id = $1 AND w.entity_type = $2 AND w.active AND w.min_amount <= $3
                         ORDER BY w.min_amount DESC, w.id LIMIT 1`, [actor.companyId, a.entityType, a.amount], c);
  if (!wf?.steps?.length) {
    const history: HistoryItem[] = [{ step: 0, name: "No approval required", by: "system", userId: actor.userId, decision: "auto", at: new Date().toISOString() }];
    const inst = await one("INSERT INTO workflow_instances (company_id, workflow_id, entity_type, entity_id, title, amount, status, requested_by, history, completed_at) VALUES ($1,$2,$3,$4,$5,$6,'approved',$7,$8,now()) RETURNING id",
      [actor.companyId, wf?.id ?? null, a.entityType, a.entityId, a.title, a.amount, actor.userId, JSON.stringify(history)], c);
    await handler(a.entityType).onApproved(c, actor, a.entityId);
    return { instanceId: inst.id as number, status: "approved" as const };
  }
  const inst = await one("INSERT INTO workflow_instances (company_id, workflow_id, entity_type, entity_id, title, amount, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    [actor.companyId, wf.id, a.entityType, a.entityId, a.title, a.amount, actor.userId], c);
  const first = wf.steps[0];
  await notifyRole(c, actor.companyId, first.role_key, { kind: "approval.requested", title: `Approval needed: ${a.title}`, body: `${first.name} · requested by ${actor.email}`, link: "/approvals" }, actor.userId);
  return { instanceId: inst.id as number, status: "pending" as const };
}

/**
 * Records one decision. The decider must hold the step's role (admins may decide any step),
 * must not be the requester, and may decide only one step of the same request.
 */
export async function decide(c: pg.PoolClient, actor: Actor & { role: string }, instanceId: number, approve: boolean, comment = "") {
  const inst = await one("SELECT * FROM workflow_instances WHERE company_id = $1 AND id = $2 FOR UPDATE", [actor.companyId, instanceId], c);
  if (!inst) throw notFound("Approval request not found");
  if (inst.status !== "pending") throw conflict(`This request is already ${inst.status}`);
  const steps = await q("SELECT * FROM workflow_steps WHERE workflow_id = $1 ORDER BY step_order", [inst.workflow_id], c);
  const step = steps.find((s) => s.step_order === inst.current_step);
  if (!step) throw conflict("Workflow step is missing; ask an administrator to check the workflow");
  if (inst.requested_by === actor.userId) throw forbidden("You can't approve your own request");
  if (actor.role !== step.role_key && actor.role !== "admin") throw forbidden(`This step needs a ${step.role_key}`);
  if ((inst.history as HistoryItem[]).some((h) => h.userId === actor.userId)) throw forbidden("You already approved an earlier step of this request");

  const history: HistoryItem[] = [...inst.history, { step: step.step_order, name: step.name, by: actor.email, userId: actor.userId, decision: approve ? "approved" : "rejected", comment: comment || undefined, at: new Date().toISOString() }];
  const next = steps.find((s) => s.step_order === inst.current_step + 1);
  const h = handler(inst.entity_type);
  if (approve && next) {
    await q("UPDATE workflow_instances SET history = $2, current_step = $3 WHERE id = $1", [inst.id, JSON.stringify(history), next.step_order], c);
    await notifyRole(c, actor.companyId, next.role_key, { kind: "approval.requested", title: `Approval needed: ${inst.title}`, body: `${next.name} · ${step.name} approved by ${actor.email}`, link: "/approvals" }, inst.requested_by);
    return { status: "pending" as const, step: next.step_order };
  }
  const status = approve ? "approved" : "rejected";
  await q("UPDATE workflow_instances SET history = $2, status = $3, completed_at = now() WHERE id = $1", [inst.id, JSON.stringify(history), status], c);
  if (approve) await h.onApproved(c, actor, inst.entity_id); else await h.onRejected(c, actor, inst.entity_id);
  await notifyUsers(c, actor.companyId, [inst.requested_by], { kind: "approval.decided", title: `${inst.title} was ${status}`, body: comment ? `${actor.email}: ${comment}` : `by ${actor.email}`, link: h.link(inst.entity_id) });
  return { status, step: inst.current_step };
}

/** Withdraws a pending approval, e.g. when its document is cancelled. */
export async function cancelApproval(c: pg.PoolClient, companyId: number, entityType: EntityType, entityId: number) {
  await q("UPDATE workflow_instances SET status = 'cancelled', completed_at = now() WHERE company_id = $1 AND entity_type = $2 AND entity_id = $3 AND status = 'pending'", [companyId, entityType, entityId], c);
}

/** Workflows every new company starts with. */
export async function createDefaultWorkflows(c: pg.PoolClient, companyId: number) {
  const add = async (entityType: EntityType, name: string, minAmount: number, steps: [string, string][]) => {
    const wf = await one("INSERT INTO approval_workflows (company_id, entity_type, name, min_amount) VALUES ($1,$2,$3,$4) RETURNING id", [companyId, entityType, name, minAmount], c);
    for (const [i, [stepName, role]] of steps.entries()) await q("INSERT INTO workflow_steps (company_id, workflow_id, step_order, name, role_key) VALUES ($1,$2,$3,$4,$5)", [companyId, wf.id, i + 1, stepName, role], c);
  };
  await add("purchase_order", "Purchase orders", 0, [["Manager approval", "manager"]]);
  await add("purchase_order", "Large purchase orders (≥ 50,000)", 50_000, [["Manager approval", "manager"], ["Executive approval", "admin"]]);
  await add("expense", "Expenses over 250", 250, [["Manager approval", "manager"]]);
  await add("leave_request", "Leave requests", 0, [["Manager approval", "manager"]]);
}
