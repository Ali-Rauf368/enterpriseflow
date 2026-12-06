import type { FastifyInstance } from "fastify";
import { requirePerm } from "../lib/auth.js";
import { overview } from "../services/bi.js";

export default async function biRoutes(app: FastifyInstance) {
  app.get("/api/bi/overview", { preHandler: requirePerm("bi.read") }, async (req) => overview(req.ctx!.companyId));
}
