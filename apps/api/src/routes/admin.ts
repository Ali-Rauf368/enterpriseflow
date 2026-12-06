import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { z } from "zod";
import { one, q } from "../db/pool.js";
import { requirePerm } from "../lib/auth.js";
import { badRequest, conflict, forbidden, notFound } from "../lib/http.js";
import { ALL_PERMISSIONS, type Permission } from "../lib/permissions.js";
import { change, idOf } from "../lib/route.js";
import { ENTITY_TYPES } from "../lib/workflows.js";
import { enqueue, jobKinds, recurringJobs, runDueJobs } from "../lib/jobs.js";
import { setupCompany } from "../services/system.js";

/** A role usable in the caller's tenant: built-in or the tenant's own. */
async function roleInTenant(tenantId: number, key: string) {
  const r = await one("SELECT id, key FROM roles WHERE key = $2 AND (tenant_id IS NULL OR tenant_id = $1)", [tenantId, key]);
  if (!r) throw badRequest(`Unknown role ${key}`);
  return r;
}

export default async function adminRoutes(app: FastifyInstance) {
  // ── companies of the tenant ──
  app.get("/api/admin/companies", { preHandler: requirePerm("admin.users") }, async (req) => ({
    companies: await q(`SELECT c.*, (SELECT COUNT(*)::int FROM memberships m WHERE m.company_id = c.id) AS members FROM companies c WHERE c.tenant_id = $1 ORDER BY c.name`, [req.ctx!.tenantId]),
  }));
  app.post("/api/admin/companies", { preHandler: requirePerm("admin.users") }, async (req, reply) => {
    const b = z.object({ name: z.string().min(1).max(200), currency: z.string().length(3).toUpperCase().default("USD"), taxRate: z.number().min(0).max(0.5).default(0.08) }).parse(req.body);
    if (await one("SELECT 1 FROM companies WHERE tenant_id = $1 AND name = $2", [req.ctx!.tenantId, b.name])) throw conflict("A company with that name already exists");
    const company = await change(req, "company.create", async (c) => {
      const co = await one("INSERT INTO companies (tenant_id, name, currency) VALUES ($1,$2,$3) RETURNING *", [req.ctx!.tenantId, b.name, b.currency], c);
      await setupCompany(c, co.id, b.taxRate);
      const admin = await one("SELECT id FROM roles WHERE tenant_id IS NULL AND key = 'admin'", [], c);
      await q("INSERT INTO memberships (user_id, company_id, role_id) VALUES ($1,$2,$3)", [req.ctx!.userId, co.id, admin.id], c);
      return co;
    }, (co) => `company:${co.id}`, { name: b.name });
    return reply.code(201).send(company);
  });

  // ── members of the current company ──
  app.get("/api/admin/members", { preHandler: requirePerm("admin.users") }, async (req) => ({
    members: await q(`SELECT m.id, u.id AS user_id, u.email, u.name, u.disabled_at, r.key AS role, r.name AS role_name, m.created_at,
                             (SELECT max(last_seen_at) FROM sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL) AS last_seen,
                             (SELECT COUNT(*)::int FROM sessions s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()) AS active_sessions
                        FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id WHERE m.company_id = $1 ORDER BY u.name`, [req.ctx!.companyId]),
  }));
  /** Adds a person to this company. New users get a one-time password returned once. */
  app.post("/api/admin/members", { preHandler: requirePerm("admin.users") }, async (req, reply) => {
    const b = z.object({ email: z.string().email().toLowerCase(), name: z.string().min(1).max(100), role: z.string().min(1) }).parse(req.body);
    const role = await roleInTenant(req.ctx!.tenantId, b.role);
    if (role.key === "admin" && req.ctx!.role !== "admin") throw forbidden("Only administrators can grant the administrator role");
    const r = await change(req, "member.add", async (c) => {
      let user = await one("SELECT id FROM users WHERE email = $1", [b.email], c);
      let tempPassword: string | undefined;
      if (!user) {
        tempPassword = crypto.randomBytes(9).toString("base64url");
        user = await one("INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) RETURNING id", [b.email, b.name, await bcrypt.hash(tempPassword, 10)], c);
      }
      if (await one("SELECT 1 FROM memberships WHERE user_id = $1 AND company_id = $2", [user.id, req.ctx!.companyId], c)) throw conflict("That person is already a member");
      const m = await one("INSERT INTO memberships (user_id, company_id, role_id) VALUES ($1,$2,$3) RETURNING id", [user.id, req.ctx!.companyId, role.id], c);
      return { membershipId: m.id, userId: user.id, tempPassword };
    }, b.email, { role: b.role });
    return reply.code(201).send(r);
  });
  app.patch("/api/admin/members/:id", { preHandler: requirePerm("admin.users") }, async (req) => {
    const id = idOf(req);
    const { role } = z.object({ role: z.string().min(1) }).parse(req.body);
    const r = await roleInTenant(req.ctx!.tenantId, role);
    if (r.key === "admin" && req.ctx!.role !== "admin") throw forbidden("Only administrators can grant the administrator role");
    return change(req, "member.role", async (c) => {
      const m = await one("SELECT m.*, r.key FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.id = $1 AND m.company_id = $2 FOR UPDATE", [id, req.ctx!.companyId], c);
      if (!m) throw notFound("Member not found");
      if (m.key === "admin" && r.key !== "admin" && (await one("SELECT COUNT(*)::int AS n FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.company_id = $1 AND r.key = 'admin'", [req.ctx!.companyId], c))!.n <= 1)
        throw conflict("The company needs at least one administrator");
      await q("UPDATE memberships SET role_id = $2 WHERE id = $1", [id, r.id], c);
      return { ok: true };
    }, `membership:${id}`, { role });
  });
  app.delete("/api/admin/members/:id", { preHandler: requirePerm("admin.users") }, async (req) => {
    const id = idOf(req);
    return change(req, "member.remove", async (c) => {
      const m = await one("SELECT * FROM memberships WHERE id = $1 AND company_id = $2", [id, req.ctx!.companyId], c);
      if (!m) throw notFound("Member not found");
      if (m.user_id === req.ctx!.userId) throw conflict("You can't remove yourself");
      await q("DELETE FROM memberships WHERE id = $1", [id], c);
      await q("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND company_id = $2 AND revoked_at IS NULL", [m.user_id, req.ctx!.companyId], c);
      return { ok: true };
    }, `membership:${id}`);
  });
  /** Signs a member out of every session in this company. */
  app.post("/api/admin/members/:id/revoke-sessions", { preHandler: requirePerm("admin.users") }, async (req) => {
    const id = idOf(req);
    return change(req, "member.revoke_sessions", async (c) => {
      const m = await one("SELECT user_id FROM memberships WHERE id = $1 AND company_id = $2", [id, req.ctx!.companyId], c);
      if (!m) throw notFound("Member not found");
      const s = await q("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND company_id = $2 AND revoked_at IS NULL RETURNING id", [m.user_id, req.ctx!.companyId], c);
      return { revoked: s.length };
    }, `membership:${id}`);
  });

  // ── roles & permissions ──
  app.get("/api/admin/permissions", { preHandler: requirePerm("admin.roles") }, async () => ({ permissions: await q("SELECT * FROM permissions ORDER BY module, code") }));
  app.get("/api/admin/roles", { preHandler: requirePerm("admin.users") }, async (req) => ({
    roles: await q(`SELECT r.id, r.key, r.name, r.description, r.tenant_id IS NULL AS builtin,
                           ARRAY(SELECT permission_code FROM role_permissions WHERE role_id = r.id ORDER BY 1) AS permissions,
                           (SELECT COUNT(*)::int FROM memberships m JOIN companies c ON c.id = m.company_id WHERE m.role_id = r.id AND c.tenant_id = $1) AS members
                      FROM roles r WHERE r.tenant_id IS NULL OR r.tenant_id = $1 ORDER BY r.tenant_id NULLS FIRST, r.id`, [req.ctx!.tenantId]),
  }));
  const roleBody = z.object({ name: z.string().min(1).max(60), description: z.string().max(300).default(""), permissions: z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])).max(100) });
  app.post("/api/admin/roles", { preHandler: requirePerm("admin.roles") }, async (req, reply) => {
    const b = roleBody.extend({ key: z.string().regex(/^[a-z][a-z0-9_]{1,30}$/, "lowercase letters, digits and _") }).parse(req.body);
    if (await one("SELECT 1 FROM roles WHERE key = $1 AND (tenant_id IS NULL OR tenant_id = $2)", [b.key, req.ctx!.tenantId])) throw conflict("A role with that key exists");
    const r = await change(req, "role.create", async (c) => {
      const role = await one("INSERT INTO roles (tenant_id, key, name, description) VALUES ($1,$2,$3,$4) RETURNING *", [req.ctx!.tenantId, b.key, b.name, b.description], c);
      for (const p of new Set(b.permissions)) await q("INSERT INTO role_permissions (role_id, permission_code) VALUES ($1,$2)", [role.id, p], c);
      return role;
    }, b.key, { permissions: b.permissions });
    return reply.code(201).send(r);
  });
  app.put("/api/admin/roles/:id", { preHandler: requirePerm("admin.roles") }, async (req) => {
    const id = idOf(req);
    const b = roleBody.parse(req.body);
    return change(req, "role.update", async (c) => {
      const role = await one("SELECT * FROM roles WHERE id = $1 AND tenant_id = $2", [id, req.ctx!.tenantId], c);
      if (!role) throw notFound("Custom role not found (built-in roles can't be edited)");
      await q("UPDATE roles SET name = $2, description = $3 WHERE id = $1", [id, b.name, b.description], c);
      await q("DELETE FROM role_permissions WHERE role_id = $1", [id], c);
      for (const p of new Set(b.permissions)) await q("INSERT INTO role_permissions (role_id, permission_code) VALUES ($1,$2)", [id, p], c);
      return { ok: true };
    }, `role:${id}`, { permissions: b.permissions });
  });
  app.delete("/api/admin/roles/:id", { preHandler: requirePerm("admin.roles") }, async (req) => {
    const id = idOf(req);
    return change(req, "role.delete", async (c) => {
      const role = await one("SELECT * FROM roles WHERE id = $1 AND tenant_id = $2", [id, req.ctx!.tenantId], c);
      if (!role) throw notFound("Custom role not found");
      if (await one("SELECT 1 FROM memberships WHERE role_id = $1", [id], c)) throw conflict("Move its members to another role first");
      await q("DELETE FROM roles WHERE id = $1", [id], c);
      return { ok: true };
    }, `role:${id}`);
  });

  // ── approval workflows ──
  app.get("/api/admin/workflows", { preHandler: requirePerm("approvals.decide") }, async (req) => ({
    workflows: await q(`SELECT w.*, COALESCE((SELECT json_agg(s ORDER BY s.step_order) FROM workflow_steps s WHERE s.workflow_id = w.id), '[]') AS steps
                          FROM approval_workflows w WHERE w.company_id = $1 ORDER BY w.entity_type, w.min_amount`, [req.ctx!.companyId]),
  }));
  const workflowBody = z.object({
    entityType: z.enum(ENTITY_TYPES as [string, ...string[]]), name: z.string().min(1).max(100), minAmount: z.number().min(0).default(0), active: z.boolean().default(true),
    steps: z.array(z.object({ name: z.string().min(1).max(100), roleKey: z.string().min(1) })).min(1).max(6),
  });
  const saveSteps = async (c: import("pg").PoolClient, companyId: number, tenantId: number, workflowId: number, steps: { name: string; roleKey: string }[]) => {
    await q("DELETE FROM workflow_steps WHERE workflow_id = $1", [workflowId], c);
    for (const [i, s] of steps.entries()) {
      await roleInTenant(tenantId, s.roleKey);
      await q("INSERT INTO workflow_steps (company_id, workflow_id, step_order, name, role_key) VALUES ($1,$2,$3,$4,$5)", [companyId, workflowId, i + 1, s.name, s.roleKey], c);
    }
  };
  app.post("/api/admin/workflows", { preHandler: requirePerm("admin.workflows") }, async (req, reply) => {
    const b = workflowBody.parse(req.body);
    const wf = await change(req, "workflow.create", async (c, a) => {
      const w = await one("INSERT INTO approval_workflows (company_id, entity_type, name, min_amount, active) VALUES ($1,$2,$3,$4,$5) RETURNING *", [a.companyId, b.entityType, b.name, b.minAmount, b.active], c);
      await saveSteps(c, a.companyId, req.ctx!.tenantId, w.id, b.steps);
      return w;
    }, (w) => `workflow:${w.id}`, b);
    return reply.code(201).send(wf);
  });
  app.put("/api/admin/workflows/:id", { preHandler: requirePerm("admin.workflows") }, async (req) => {
    const id = idOf(req);
    const b = workflowBody.parse(req.body);
    return change(req, "workflow.update", async (c, a) => {
      if (await one("SELECT 1 FROM workflow_instances WHERE workflow_id = $1 AND status = 'pending'", [id], c)) throw conflict("Requests are waiting on this workflow; decide them before changing its steps");
      const w = await one("UPDATE approval_workflows SET entity_type = $3, name = $4, min_amount = $5, active = $6 WHERE company_id = $1 AND id = $2 RETURNING *", [a.companyId, id, b.entityType, b.name, b.minAmount, b.active], c);
      if (!w) throw notFound("Workflow not found");
      await saveSteps(c, a.companyId, req.ctx!.tenantId, id, b.steps);
      return w;
    }, `workflow:${id}`, b);
  });

  // ── background jobs ──
  app.get("/api/admin/jobs", { preHandler: requirePerm("admin.jobs") }, async () => ({
    kinds: jobKinds(), recurring: recurringJobs(),
    jobs: await q("SELECT id, company_id, kind, status, attempts, max_attempts, run_at, result, last_error, created_at, finished_at FROM background_jobs ORDER BY id DESC LIMIT 100"),
  }));
  app.post("/api/admin/jobs", { preHandler: requirePerm("admin.jobs") }, async (req, reply) => {
    const { kind } = z.object({ kind: z.string() }).parse(req.body);
    if (!jobKinds().includes(kind)) throw badRequest(`Unknown job ${kind}`);
    const job = await enqueue(kind);
    await runDueJobs(5);
    return reply.code(201).send(await one("SELECT id, kind, status, result, last_error FROM background_jobs WHERE id = $1", [job!.id]));
  });
  app.post("/api/admin/jobs/:id/retry", { preHandler: requirePerm("admin.jobs") }, async (req) => {
    const j = await one("UPDATE background_jobs SET status = 'queued', attempts = 0, run_at = now(), last_error = NULL WHERE id = $1 AND status = 'failed' RETURNING id", [idOf(req)]);
    if (!j) throw conflict("Only failed jobs can be retried");
    return { ok: true };
  });

  app.get("/api/admin/audit", { preHandler: requirePerm("audit.read") }, async (req) => {
    const { action } = z.object({ action: z.string().max(60).optional() }).parse(req.query);
    return { events: await q("SELECT * FROM audit_logs WHERE company_id = $1 AND ($2::text IS NULL OR action LIKE $2 || '%') ORDER BY id DESC LIMIT 300", [req.ctx!.companyId, action ?? null]) };
  });
}
