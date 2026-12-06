import pg from "pg";
import { env } from "../lib/env.js";

// BIGINT and NUMERIC come back as strings by default; amounts here fit safely in JS numbers.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
// DATE stays a plain YYYY-MM-DD string (no timezone shifts)
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 15, idleTimeoutMillis: 30_000 });
pool.on("error", (e) => console.error("pg pool error:", e.message));

export type Db = Pick<pg.PoolClient, "query">;

export async function q<T = any>(text: string, params: unknown[] = [], db: Db = pool): Promise<T[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return (await db.query(text, params)).rows as T[];
}
export async function one<T = any>(text: string, params: unknown[] = [], db: Db = pool): Promise<T | null> { // eslint-disable-line @typescript-eslint/no-explicit-any
  return (await db.query(text, params)).rows[0] ?? null;
}

/** Runs fn inside a transaction on one client. */
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const r = await fn(c);
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
