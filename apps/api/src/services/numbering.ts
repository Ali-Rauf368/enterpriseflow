import type pg from "pg";
import { one } from "../db/pool.js";

/** Next document number per company (INV-00001, …). The company row lock serialises concurrent numbering. */
export async function nextNumber(c: pg.PoolClient, table: "invoices" | "quotations" | "purchase_orders", companyId: number, prefix: string) {
  await one("SELECT id FROM companies WHERE id = $1 FOR UPDATE", [companyId], c);
  const n = (await one(`SELECT COUNT(*)::int + 1 AS n FROM ${table} WHERE company_id = $1`, [companyId], c))!.n;
  return `${prefix}-${String(n).padStart(5, "0")}`;
}
