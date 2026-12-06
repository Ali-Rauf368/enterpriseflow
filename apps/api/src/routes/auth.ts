import type { FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { one, q } from "../db/pool.js";
import { sign, requireRole, ROLES, SESSION_COOKIE } from "../lib/auth.js";
import { audit } from "../lib/audit.js";
import { env } from "../lib/env.js";
import { conflict } from "../lib/http.js";

const DUMMY_HASH = bcrypt.hashSync("timing-equaliser", 10);
const cookie = { httpOnly: true, sameSite: "lax" as const, secure: env.NODE_ENV === "production", path: "/", maxAge: 12 * 3600 };

export default async function authRoutes(app: FastifyInstance) {
  app.post("/api/auth/login", { config: { rateLimit: { max: Number(process.env.LOGIN_RATE_LIMIT ?? 10), timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(1).max(200) }).parse(req.body);
    const user = await one("SELECT * FROM users WHERE email = $1", [body.email]);
    const ok = user ? await bcrypt.compare(body.password, user.password_hash) : (await bcrypt.compare(body.password, DUMMY_HASH), false);
    if (!user || !ok) { await audit(body.email, "auth.login_failed", "", {}, req.ip); return reply.code(401).send({ error: "unauthorized", message: "Invalid email or password" }); }
    const session = { id: user.id, email: user.email, name: user.name, role: user.role };
    const token = await sign(session);
    await audit(user.email, "auth.login", "", {}, req.ip);
    return reply.setCookie(SESSION_COOKIE, token, cookie).send({ user: session, token });
  });
  app.post("/api/auth/logout", async (_req, reply) => reply.clearCookie(SESSION_COOKIE, { path: "/" }).send({ ok: true }));
  app.get("/api/auth/me", { preHandler: requireRole("viewer") }, async (req) => ({ user: req.user }));

  // ── user administration ──
  app.get("/api/users", { preHandler: requireRole("admin") }, async () => ({ users: await q("SELECT id, email, name, role, created_at FROM users ORDER BY id") }));
  app.post("/api/users", { preHandler: requireRole("admin") }, async (req, reply) => {
    const b = z.object({ email: z.string().email().toLowerCase(), name: z.string().min(1).max(100), role: z.enum(ROLES), password: z.string().min(10).max(200) }).parse(req.body);
    if (await one("SELECT 1 FROM users WHERE email = $1", [b.email])) throw conflict("A user with that email already exists");
    const u = await one("INSERT INTO users (email, name, role, password_hash) VALUES ($1,$2,$3,$4) RETURNING id, email, name, role", [b.email, b.name, b.role, await bcrypt.hash(b.password, 10)]);
    await audit(req.user!.email, "user.create", b.email, { role: b.role }, req.ip);
    return reply.code(201).send(u);
  });
  app.get("/api/audit", { preHandler: requireRole("manager") }, async () => ({ events: await q("SELECT * FROM audit_log ORDER BY id DESC LIMIT 200") }));
}
