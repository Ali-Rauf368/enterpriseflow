import type pg from "pg";
import { one, q } from "../db/pool.js";
import { badRequest, conflict, money, owned } from "../lib/http.js";
import type { Actor } from "../lib/auth.js";
import { cancelApproval, registerApprovalHandler, startApproval } from "../lib/workflows.js";
import { ACCOUNTS as A, postEntry } from "./ledger.js";

/** Flat withholding rate applied to gross pay. */
export const TAX_RATE = 0.2;

/** Drafts a monthly run with one payroll record per employee employed that month. */
export async function createPayrollRun(c: pg.PoolClient, actor: Actor, period: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw badRequest("period must be YYYY-MM");
  if (await one("SELECT 1 FROM payroll_runs WHERE company_id = $1 AND period = $2", [actor.companyId, period], c)) throw conflict(`A payroll run for ${period} already exists`);
  const staff = await q("SELECT id, annual_salary FROM employees WHERE company_id = $1 AND status <> 'terminated' AND hired_on <= ($2 || '-01')::date + interval '1 month' - interval '1 day'", [actor.companyId, period], c);
  if (!staff.length) throw conflict("No employees to pay for this period");
  const run = await one("INSERT INTO payroll_runs (company_id, period, created_by) VALUES ($1,$2,$3) RETURNING id", [actor.companyId, period, actor.email], c);
  let gross = 0, tax = 0;
  for (const e of staff) {
    const g = money(e.annual_salary / 12), t = money(g * TAX_RATE);
    gross += g; tax += t;
    await q("INSERT INTO payroll_records (company_id, run_id, employee_id, gross, tax, net) VALUES ($1,$2,$3,$4,$5,$6)", [actor.companyId, run.id, e.id, g, t, money(g - t)], c);
  }
  gross = money(gross); tax = money(tax);
  await q("UPDATE payroll_runs SET gross = $2, tax = $3, net = $4 WHERE id = $1", [run.id, gross, tax, money(gross - tax)], c);
  return { id: run.id as number, period, gross, tax, net: money(gross - tax), employees: staff.length };
}

/** Posting pays the run: Dr Salaries (gross) / Cr Cash (net) / Cr Payroll Taxes Payable (tax). */
export async function postPayrollRun(c: pg.PoolClient, actor: Actor, id: number, date?: string) {
  const run = await owned(c, "payroll_runs", actor.companyId, id, "Payroll run", true);
  if (run.status === "posted") throw conflict("Payroll run is already posted");
  await q("UPDATE payroll_runs SET status = 'posted', posted_at = COALESCE($2::timestamptz, now()) WHERE id = $1", [id, date ?? null], c);
  await postEntry(c, actor.companyId, { memo: `Payroll ${run.period}`, source: "payroll", sourceId: id, date, by: actor.email, lines: [
    { account: A.salaries, debit: run.gross }, { account: A.cash, credit: run.net }, { account: A.payrollTax, credit: run.tax },
  ] });
}

/** Weekdays (Mon–Fri) between two ISO dates, inclusive. */
export function workdays(start: string, end: string) {
  const out: string[] = [];
  for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6 !== 0) out.push(d.toISOString().slice(0, 10));
  return out;
}

export async function requestLeave(c: pg.PoolClient, actor: Actor, r: { employeeId: number; kind: string; startDate: string; endDate: string; reason?: string }) {
  await owned(c, "employees", actor.companyId, r.employeeId, "Employee");
  const overlap = await one("SELECT 1 FROM leave_requests WHERE company_id = $1 AND employee_id = $2 AND status IN ('pending','approved') AND daterange(start_date, end_date, '[]') && daterange($3::date, $4::date, '[]')",
    [actor.companyId, r.employeeId, r.startDate, r.endDate], c);
  if (overlap) throw conflict("This overlaps another leave request for the same employee");
  const row = await one("INSERT INTO leave_requests (company_id, employee_id, kind, start_date, end_date, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
    [actor.companyId, r.employeeId, r.kind, r.startDate, r.endDate, r.reason ?? "", actor.email], c);
  const emp = await one("SELECT name FROM employees WHERE id = $1", [r.employeeId], c);
  const days = workdays(r.startDate, r.endDate).length;
  const a = await startApproval(c, actor, { entityType: "leave_request", entityId: row.id, amount: days, title: `${r.kind} leave: ${emp.name}, ${days} day${days === 1 ? "" : "s"} from ${r.startDate}` });
  return { ...row, status: a.status === "approved" ? "approved" : "pending" };
}

export async function cancelLeave(c: pg.PoolClient, actor: Actor, id: number) {
  const lr = await one("UPDATE leave_requests SET status = 'cancelled' WHERE company_id = $1 AND id = $2 AND status = 'pending' RETURNING id", [actor.companyId, id], c);
  if (!lr) throw conflict("Only pending leave requests can be cancelled");
  await cancelApproval(c, actor.companyId, "leave_request", id);
}

registerApprovalHandler("leave_request", {
  link: () => "/hr?tab=leave",
  async onApproved(c, actor, id) {
    const lr = await one("UPDATE leave_requests SET status = 'approved' WHERE company_id = $1 AND id = $2 RETURNING *", [actor.companyId, id], c);
    // approved leave shows on the attendance sheet
    for (const day of workdays(lr.start_date, lr.end_date))
      await q(`INSERT INTO attendance (company_id, employee_id, work_date, status, hours) VALUES ($1,$2,$3,'leave',0)
               ON CONFLICT (employee_id, work_date) DO UPDATE SET status = 'leave', hours = 0, check_in = NULL, check_out = NULL`, [actor.companyId, lr.employee_id, day], c);
  },
  onRejected: async (c, actor, id) => { await q("UPDATE leave_requests SET status = 'rejected' WHERE company_id = $1 AND id = $2", [actor.companyId, id], c); },
});

/** Records (or corrects) one employee-day. Hours come from check-in/out when both are given. */
export async function recordAttendance(c: pg.PoolClient, actor: Actor, a: { employeeId: number; workDate: string; status: string; checkIn?: string | null; checkOut?: string | null; hours?: number }) {
  await owned(c, "employees", actor.companyId, a.employeeId, "Employee");
  const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  let hours = a.hours ?? 0;
  if (a.checkIn && a.checkOut) {
    if (toMin(a.checkOut) <= toMin(a.checkIn)) throw badRequest("Check-out must be after check-in");
    hours = Math.round(((toMin(a.checkOut) - toMin(a.checkIn)) / 60) * 100) / 100;
  }
  if (a.status === "absent" || a.status === "leave") hours = 0;
  return one(`INSERT INTO attendance (company_id, employee_id, work_date, status, check_in, check_out, hours) VALUES ($1,$2,$3,$4,$5,$6,$7)
              ON CONFLICT (employee_id, work_date) DO UPDATE SET status = EXCLUDED.status, check_in = EXCLUDED.check_in, check_out = EXCLUDED.check_out, hours = EXCLUDED.hours
              RETURNING *`, [actor.companyId, a.employeeId, a.workDate, a.status, a.checkIn ?? null, a.checkOut ?? null, hours], c);
}
