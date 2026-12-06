import { one, type Db } from "../db/pool.js";

/** An error with an HTTP status, turned into a JSON response by the app's error handler. */
export class HttpError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}
export const badRequest = (m: string) => new HttpError(400, m);
export const notFound = (m = "Not found") => new HttpError(404, m);
export const conflict = (m: string) => new HttpError(409, m);
export const forbidden = (m: string) => new HttpError(403, m);

/** Rounds to cents so sums of NUMERIC values don't drift in floating point. */
export const money = (v: number) => Math.round(v * 100) / 100;

const SCOPED = new Set(["customers", "leads", "opportunities", "suppliers", "warehouses", "products", "employees", "departments", "projects", "tasks", "invoices", "quotations", "tax_rates", "purchase_orders", "expenses", "payroll_runs", "leave_requests"]);
/** Loads a row of the caller's company or throws 404. Rows of other companies are indistinguishable from missing ones. */
export async function owned<T = any>(db: Db, table: string, companyId: number, id: number, label = "Record", lock = false): Promise<T> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!SCOPED.has(table)) throw new Error(`owned(): unknown table ${table}`);
  const row = await one<T>(`SELECT * FROM ${table} WHERE company_id = $1 AND id = $2${lock ? " FOR UPDATE" : ""}`, [companyId, id], db);
  if (!row) throw notFound(`${label} not found`);
  return row;
}
