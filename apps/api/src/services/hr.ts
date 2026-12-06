import type pg from "pg";
import { one, q } from "../db/pool.js";
import { badRequest, conflict, notFound, money } from "../lib/http.js";
import { ACCOUNTS as A, postEntry } from "./ledger.js";

/** Flat withholding rate applied to gross pay. */
export const TAX_RATE = 0.2;

/** Drafts a monthly run with one payslip per active or on-leave employee. */
export async function createPayrollRun(c: pg.PoolClient, period: string, by: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw badRequest("period must be YYYY-MM");
  if (await one("SELECT 1 FROM payroll_runs WHERE period = $1", [period], c)) throw conflict(`A payroll run for ${period} already exists`);
  const staff = await q("SELECT id, annual_salary FROM employees WHERE status <> 'terminated' AND hired_on <= ($1 || '-01')::date + interval '1 month' - interval '1 day'", [period], c);
  if (!staff.length) throw conflict("No employees to pay for this period");
  const run = await one("INSERT INTO payroll_runs (period, created_by) VALUES ($1,$2) RETURNING id", [period, by], c);
  let gross = 0, tax = 0;
  for (const e of staff) {
    const g = money(e.annual_salary / 12), t = money(g * TAX_RATE);
    gross += g; tax += t;
    await q("INSERT INTO payslips (run_id, employee_id, gross, tax, net) VALUES ($1,$2,$3,$4,$5)", [run.id, e.id, g, t, money(g - t)], c);
  }
  gross = money(gross); tax = money(tax);
  await q("UPDATE payroll_runs SET gross = $2, tax = $3, net = $4 WHERE id = $1", [run.id, gross, tax, money(gross - tax)], c);
  return { id: run.id, period, gross, tax, net: money(gross - tax), employees: staff.length };
}

/** Posting pays the run: Dr Salaries (gross) / Cr Cash (net) / Cr Payroll Taxes Payable (tax). */
export async function postPayrollRun(c: pg.PoolClient, id: number, by: string, date?: string) {
  const run = await one("SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE", [id], c);
  if (!run) throw notFound("Payroll run not found");
  if (run.status === "posted") throw conflict("Payroll run is already posted");
  await q("UPDATE payroll_runs SET status = 'posted', posted_at = COALESCE($2::timestamptz, now()) WHERE id = $1", [id, date ?? null], c);
  await postEntry(c, { memo: `Payroll ${run.period}`, source: "payroll", sourceId: id, date, by, lines: [
    { account: A.salaries, debit: run.gross }, { account: A.cash, credit: run.net }, { account: A.payrollTax, credit: run.tax },
  ] });
}

export async function decideLeave(c: pg.PoolClient, id: number, approve: boolean, by: string) {
  const lr = await one("UPDATE leave_requests SET status = $2, decided_by = $3 WHERE id = $1 AND status = 'pending' RETURNING *", [id, approve ? "approved" : "rejected", by], c);
  if (!lr) throw conflict("Leave request not found or already decided");
  return lr;
}
