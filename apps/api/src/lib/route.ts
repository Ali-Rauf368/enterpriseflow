import type pg from "pg";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { tx } from "../db/pool.js";
import { actor, type Actor } from "./auth.js";
import { audit } from "./audit.js";

export const idParam = z.object({ id: z.coerce.number().int().positive() });
export const idOf = (req: FastifyRequest) => idParam.parse(req.params).id;
export const isoDate = z.string().date();
export const positiveId = z.number().int().positive();

/** Runs a change in one transaction for the caller's company and audits it in the same transaction. */
export function change<T>(req: FastifyRequest, action: string, fn: (c: pg.PoolClient, a: Actor) => Promise<T>, target?: string | ((r: T) => string), data: Record<string, unknown> = {}) {
  const a = actor(req);
  return tx(async (c) => {
    const r = await fn(c, a);
    await audit(a.companyId, a.email, action, typeof target === "function" ? target(r) : target ?? "", data, req.ip, c);
    return r;
  });
}
