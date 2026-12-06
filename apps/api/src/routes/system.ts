import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { q } from "../db/pool.js";
import { requirePerm } from "../lib/auth.js";
import { change, idOf } from "../lib/route.js";
import { decide } from "../lib/workflows.js";

export default async function systemRoutes(app: FastifyInstance) {
  const me = { preHandler: requirePerm() };

  app.get("/api/notifications", me, async (req) => {
    const { unread } = z.object({ unread: z.coerce.boolean().optional() }).parse(req.query);
    const [list, count] = await Promise.all([
      q("SELECT * FROM notifications WHERE user_id = $1 AND company_id = $2 AND ($3::boolean IS NOT TRUE OR read_at IS NULL) ORDER BY id DESC LIMIT 50", [req.ctx!.userId, req.ctx!.companyId, unread ?? null]),
      q("SELECT COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND company_id = $2 AND read_at IS NULL", [req.ctx!.userId, req.ctx!.companyId]),
    ]);
    return { notifications: list, unread: count[0].n };
  });
  app.post("/api/notifications/read", me, async (req) => {
    const { ids } = z.object({ ids: z.array(z.number().int()).max(200).optional() }).parse(req.body);
    await q("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND company_id = $2 AND read_at IS NULL AND ($3::bigint[] IS NULL OR id = ANY($3))", [req.ctx!.userId, req.ctx!.companyId, ids ?? null]);
    return { ok: true };
  });

  /** Requests waiting on the caller: their role matches the current step, they didn't raise it and haven't decided an earlier step. */
  app.get("/api/approvals", me, async (req) => {
    const { scope } = z.object({ scope: z.enum(["mine", "requested", "all"]).default("mine") }).parse(req.query);
    const c = req.ctx!;
    const base = `SELECT i.*, u.name AS requester, s.name AS step_name, s.role_key AS step_role, w.name AS workflow,
                         (SELECT COUNT(*)::int FROM workflow_steps WHERE workflow_id = i.workflow_id) AS steps
                    FROM workflow_instances i JOIN users u ON u.id = i.requested_by
                    LEFT JOIN approval_workflows w ON w.id = i.workflow_id
                    LEFT JOIN workflow_steps s ON s.workflow_id = i.workflow_id AND s.step_order = i.current_step
                   WHERE i.company_id = $1`;
    if (scope === "mine") {
      if (!c.permissions.includes("approvals.decide")) return { approvals: [] };
      return { approvals: await q(`${base} AND i.status = 'pending' AND i.requested_by <> $2 AND (s.role_key = $3 OR $3 = 'admin')
                                     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(i.history) h WHERE (h->>'userId')::int = $2) ORDER BY i.created_at`, [c.companyId, c.userId, c.role]) };
    }
    if (scope === "requested") return { approvals: await q(`${base} AND i.requested_by = $2 ORDER BY i.id DESC LIMIT 100`, [c.companyId, c.userId]) };
    if (!c.permissions.includes("audit.read")) return { approvals: [] };
    return { approvals: await q(`${base} ORDER BY i.id DESC LIMIT 200`, [c.companyId]) };
  });
  app.post("/api/approvals/:id/decision", { preHandler: requirePerm("approvals.decide") }, async (req) => {
    const id = idOf(req);
    const b = z.object({ approve: z.boolean(), comment: z.string().max(500).default("") }).parse(req.body);
    return change(req, b.approve ? "approval.approve" : "approval.reject", (c, a) => decide(c, { ...a, role: req.ctx!.role }, id, b.approve, b.comment), `approval:${id}`, { comment: b.comment });
  });
}
