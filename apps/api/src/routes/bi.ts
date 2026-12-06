import type { FastifyInstance } from "fastify";
import { requireRole } from "../lib/auth.js";
import { overview } from "../services/bi.js";

export default async function biRoutes(app: FastifyInstance) {
  app.get("/api/bi/overview", { preHandler: requireRole("viewer") }, async () => overview());
}
