import "@fastify/cookie";
import { SignJWT, jwtVerify } from "jose";
import type { FastifyReply, FastifyRequest } from "fastify";
import { env } from "./env.js";

const secret = new TextEncoder().encode(env.JWT_SECRET);
export const ROLES = ["viewer", "staff", "manager", "admin"] as const;
export type Role = (typeof ROLES)[number];
export interface SessionUser { id: number; email: string; name: string; role: Role }
const RANK: Record<Role, number> = { viewer: 0, staff: 1, manager: 2, admin: 3 };
export const SESSION_COOKIE = "ef_session";

export const sign = (u: SessionUser, ttl = "12h") =>
  new SignJWT({ email: u.email, name: u.name, role: u.role }).setProtectedHeader({ alg: "HS256" }).setSubject(String(u.id)).setIssuedAt().setExpirationTime(ttl).sign(secret);

export async function verify(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, secret);
    return { id: Number(payload.sub), email: String(payload.email), name: String(payload.name), role: payload.role as Role };
  } catch { return null; }
}

declare module "fastify" { interface FastifyRequest { user?: SessionUser } }

function tokenOf(req: FastifyRequest) {
  const h = req.headers.authorization;
  if (h?.startsWith("Bearer ")) return h.slice(7);
  return (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
}

/**
 * Route guard: requires a session with at least the given role.
 * viewer reads; staff records day-to-day work; manager approves; admin posts payroll and manages users.
 */
export const requireRole = (role: Role) => async (req: FastifyRequest, reply: FastifyReply) => {
  const t = tokenOf(req);
  const user = t ? await verify(t) : null;
  if (!user) return reply.code(401).send({ error: "unauthorized", message: "Sign in required" });
  if (RANK[user.role] < RANK[role]) return reply.code(403).send({ error: "forbidden", message: `Requires ${role} role` });
  req.user = user;
};
