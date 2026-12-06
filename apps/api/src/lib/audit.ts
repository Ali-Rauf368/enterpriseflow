import { q, type Db } from "../db/pool.js";

/** Append-only audit trail of every change, scoped to a company. */
export function audit(companyId: number | null, actor: string, action: string, target = "", data: Record<string, unknown> = {}, ip?: string, db?: Db) {
  return q("INSERT INTO audit_logs (company_id, actor, action, target, data, ip) VALUES ($1,$2,$3,$4,$5,$6)", [companyId, actor, action, target, data, ip ?? null], db)
    .catch((e) => console.error("audit failed:", e.message));
}
