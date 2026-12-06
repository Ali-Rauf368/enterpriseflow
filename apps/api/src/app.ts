import Fastify from "fastify";
import cors from "@fastify/cors";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { ZodError } from "zod";
import { env } from "./lib/env.js";
import { pool } from "./db/pool.js";
import authRoutes from "./routes/auth.js";
import financeRoutes from "./routes/finance.js";
import inventoryRoutes from "./routes/inventory.js";
import hrRoutes from "./routes/hr.js";
import biRoutes from "./routes/bi.js";
import crmRoutes from "./routes/crm.js";
import projectRoutes from "./routes/projects.js";
import adminRoutes from "./routes/admin.js";
import systemRoutes from "./routes/system.js";
import "./services/system.js"; // registers background jobs

export async function buildApp() {
  const app = Fastify({
    logger: env.NODE_ENV === "test" ? false : { level: env.LOG_LEVEL, redact: ["req.headers.authorization", "req.headers.cookie"] },
    disableRequestLogging: true,
    trustProxy: true,
    bodyLimit: 1024 * 1024,
    genReqId: () => crypto.randomUUID(),
  });
  await app.register(cors, { origin: env.WEB_ORIGIN.split(","), credentials: true });
  await app.register(cookie);
  await app.register(rateLimit, { max: Number(process.env.API_RATE_LIMIT ?? 1200), timeWindow: "1 minute" });

  app.setErrorHandler((err: Error, req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "validation_error", message: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "), issues: err.issues });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? "internal_error" : "request_error", message: status >= 500 && env.NODE_ENV === "production" ? "Internal error" : err.message, requestId: req.id });
  });

  app.get("/healthz", async () => ({ ok: true }));
  app.get("/readyz", async () => { await pool.query("SELECT 1"); return { ok: true }; });
  await app.register(authRoutes);
  await app.register(financeRoutes);
  await app.register(inventoryRoutes);
  await app.register(hrRoutes);
  await app.register(biRoutes);
  await app.register(crmRoutes);
  await app.register(projectRoutes);
  await app.register(adminRoutes);
  await app.register(systemRoutes);
  return app;
}
