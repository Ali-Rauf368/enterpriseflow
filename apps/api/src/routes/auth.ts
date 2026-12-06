import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { one, q } from "../db/pool.js";
import { createSession, loadContext, requirePerm, SESSION_COOKIE, SESSION_HOURS } from "../lib/auth.js";
import { audit } from "../lib/audit.js";
import { env } from "../lib/env.js";
import { forbidden, notFound } from "../lib/http.js";

const DUMMY_HASH = bcrypt.hashSync("timing-equaliser", 10);
const cookie = { httpOnly: true, sameSite: "lax" as const, secure: env.NODE_ENV === "production", path: "/", maxAge: SESSION_HOURS * 3600 };
const companiesOf = (userId: number) => q(`SELECT c.id, c.name, c.tenant_id, t.name AS tenant, r.key AS role, r.name AS role_name FROM memberships m
  JOIN companies c ON c.id = m.company_id JOIN tenants t ON t.id = c.tenant_id JOIN roles r ON r.id = m.role_id WHERE m.user_id = $1 ORDER BY t.name, c.name`, [userId]);

export default async function authRoutes(app: FastifyInstance) {
  app.post("/api/auth/login", { config: { rateLimit: { max: Number(process.env.LOGIN_RATE_LIMIT ?? 10), timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(1).max(200), companyId: z.number().int().positive().optional() }).parse(req.body);
    const user = await one("SELECT * FROM users WHERE email = $1", [body.email]);
    const ok = user && !user.disabled_at ? await bcrypt.compare(body.password, user.password_hash) : (await bcrypt.compare(body.password, DUMMY_HASH), false);
    if (!user || !ok) { await audit(null, body.email, "auth.login_failed", "", {}, req.ip); return reply.code(401).send({ error: "unauthorized", message: "Invalid email or password" }); }
    const companies = await companiesOf(user.id);
    const company = body.companyId ? companies.find((c) => c.id === body.companyId) : companies[0];
    if (!company) return reply.code(403).send({ error: "forbidden", message: companies.length ? "You are not a member of that company" : "Your account has no company access yet" });
    const { token } = await createSession(user.id, company.id, req.ip, req.headers["user-agent"]);
    await audit(company.id, user.email, "auth.login", "", {}, req.ip);
    return reply.setCookie(SESSION_COOKIE, token, cookie).send({ token, companyId: company.id });
  });

  app.post("/api/auth/logout", async (req, reply) => {
    const t = req.headers.authorization?.slice(7) ?? (req.cookies as Record<string, string>)[SESSION_COOKIE];
    if (t) { const ctx = await loadContext(t); if (ctx) await q("UPDATE sessions SET revoked_at = now() WHERE id = $1", [ctx.sessionId]); }
    return reply.clearCookie(SESSION_COOKIE, { path: "/" }).send({ ok: true });
  });

  app.get("/api/auth/me", { preHandler: requirePerm() }, async (req) => {
    const { sessionId: _, ...ctx } = req.ctx!;
    return { user: ctx, companies: await companiesOf(ctx.userId) };
  });

  /** Moves the current session to another company the user belongs to. */
  app.post("/api/auth/switch-company", { preHandler: requirePerm() }, async (req) => {
    const { companyId } = z.object({ companyId: z.number().int().positive() }).parse(req.body);
    if (!(await one("SELECT 1 FROM memberships WHERE user_id = $1 AND company_id = $2", [req.ctx!.userId, companyId]))) throw forbidden("You are not a member of that company");
    await q("UPDATE sessions SET company_id = $2 WHERE id = $1", [req.ctx!.sessionId, companyId]);
    await audit(companyId, req.ctx!.email, "auth.switch_company", `company:${companyId}`, {}, req.ip);
    return { ok: true };
  });

  app.get("/api/auth/sessions", { preHandler: requirePerm() }, async (req) => ({
    sessions: await q(`SELECT s.id, s.ip, s.user_agent, s.created_at, s.last_seen_at, s.expires_at, c.name AS company, s.id = $2 AS current
                         FROM sessions s JOIN companies c ON c.id = s.company_id WHERE s.user_id = $1 AND s.revoked_at IS NULL AND s.expires_at > now() ORDER BY s.last_seen_at DESC`, [req.ctx!.userId, req.ctx!.sessionId]),
  }));
  app.delete("/api/auth/sessions/:sid", { preHandler: requirePerm() }, async (req) => {
    const { sid } = z.object({ sid: z.string().uuid() }).parse(req.params);
    const s = await one("UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id", [sid, req.ctx!.userId]);
    if (!s) throw notFound("Session not found");
    return { ok: true };
  });
  app.post("/api/auth/password", { preHandler: requirePerm() }, async (req) => {
    const b = z.object({ current: z.string().min(1), next: z.string().min(10).max(200) }).parse(req.body);
    const u = await one("SELECT password_hash FROM users WHERE id = $1", [req.ctx!.userId]);
    if (!(await bcrypt.compare(b.current, u.password_hash))) throw forbidden("Current password is wrong");
    await q("UPDATE users SET password_hash = $2 WHERE id = $1", [req.ctx!.userId, await bcrypt.hash(b.next, 10)]);
    // sign out everywhere else
    await q("UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL", [req.ctx!.userId, req.ctx!.sessionId]);
    await audit(req.ctx!.companyId, req.ctx!.email, "auth.password_changed", "", {}, req.ip);
    return { ok: true };
  });
}
