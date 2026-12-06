import "@fastify/cookie";
import { SignJWT, jwtVerify } from "jose";
import type { FastifyReply, FastifyRequest } from "fastify";
import { env } from "./env.js";
import { one, q } from "../db/pool.js";
import type { Permission } from "./permissions.js";

const secret = new TextEncoder().encode(env.JWT_SECRET);
export const SESSION_COOKIE = "ef_session";
export const SESSION_HOURS = 12;

/** Who is calling and in which company. Every service call is scoped by companyId. */
export interface Ctx {
  sessionId: string;
  userId: number;
  email: string;
  name: string;
  tenantId: number;
  companyId: number;
  companyName: string;
  role: string;
  roleName: string;
  permissions: Permission[];
}
/** The minimum a service needs to act and be audited. */
export type Actor = Pick<Ctx, "companyId" | "userId" | "email">;

declare module "fastify" { interface FastifyRequest { ctx?: Ctx } }

export async function createSession(userId: number, companyId: number, ip?: string, userAgent?: string) {
  const s = await one<{ id: string }>("INSERT INTO sessions (user_id, company_id, ip, user_agent, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(hours => $5)) RETURNING id",
    [userId, companyId, ip ?? null, userAgent?.slice(0, 300) ?? null, SESSION_HOURS]);
  const token = await new SignJWT({ sid: s!.id }).setProtectedHeader({ alg: "HS256" }).setSubject(String(userId)).setIssuedAt().setExpirationTime(`${SESSION_HOURS}h`).sign(secret);
  return { token, sessionId: s!.id };
}

/** Resolves a token to a live session: not revoked or expired, user enabled, still a member of the company. */
export async function loadContext(token: string): Promise<Ctx | null> {
  let sid: string;
  try { sid = String((await jwtVerify(token, secret)).payload.sid); } catch { return null; }
  const row = await one(`
    SELECT s.id AS session_id, u.id AS user_id, u.email, u.name, c.tenant_id, c.id AS company_id, c.name AS company_name, r.key AS role, r.name AS role_name,
           ARRAY(SELECT permission_code FROM role_permissions WHERE role_id = r.id) AS permissions, s.last_seen_at < now() - interval '1 minute' AS stale
      FROM sessions s
      JOIN users u ON u.id = s.user_id AND u.disabled_at IS NULL
      JOIN memberships m ON m.user_id = u.id AND m.company_id = s.company_id
      JOIN roles r ON r.id = m.role_id
      JOIN companies c ON c.id = s.company_id
     WHERE s.id = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [sid]);
  if (!row) return null;
  if (row.stale) q("UPDATE sessions SET last_seen_at = now() WHERE id = $1", [sid]).catch(() => {});
  return { sessionId: row.session_id, userId: row.user_id, email: row.email, name: row.name, tenantId: row.tenant_id, companyId: row.company_id,
    companyName: row.company_name, role: row.role, roleName: row.role_name, permissions: row.permissions };
}

function tokenOf(req: FastifyRequest) {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7);
  return (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
}

export const can = (ctx: Ctx | undefined, p: Permission) => Boolean(ctx?.permissions.includes(p));

/** Route guard: a live session holding every listed permission (none = any signed-in user). */
export const requirePerm = (...perms: Permission[]) => async (req: FastifyRequest, reply: FastifyReply) => {
  const t = tokenOf(req);
  const ctx = t ? await loadContext(t) : null;
  if (!ctx) return reply.code(401).send({ error: "unauthorized", message: "Sign in required" });
  const missing = perms.filter((p) => !ctx.permissions.includes(p));
  if (missing.length) return reply.code(403).send({ error: "forbidden", message: `Missing permission: ${missing.join(", ")}` });
  req.ctx = ctx;
};

export const actor = (req: FastifyRequest): Actor => ({ companyId: req.ctx!.companyId, userId: req.ctx!.userId, email: req.ctx!.email });
