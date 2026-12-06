import type pg from "pg";
import { one, q, type Db } from "../db/pool.js";
import { badRequest, conflict, money, owned } from "../lib/http.js";
import type { Actor } from "../lib/auth.js";
import { createInvoice } from "./finance.js";

/** Hours in a working year; an employee's hourly cost is annual salary / this. */
export const WORK_HOURS_PER_YEAR = 2080;
export const BUDGET_CATEGORIES = ["labor", "materials", "expenses", "other"] as const;

export async function createProject(c: pg.PoolClient, actor: Actor, p: { code: string; name: string; customerId?: number; managerId?: number; startDate?: string; endDate?: string; billableRate?: number; status?: string; budgets?: Partial<Record<(typeof BUDGET_CATEGORIES)[number], number>> }) {
  if (p.customerId) await owned(c, "customers", actor.companyId, p.customerId, "Customer");
  if (p.startDate && p.endDate && p.endDate < p.startDate) throw badRequest("End date is before start date");
  if (await one("SELECT 1 FROM projects WHERE company_id = $1 AND code = $2", [actor.companyId, p.code], c)) throw conflict(`Project code ${p.code} is taken`);
  const row = await one(`INSERT INTO projects (company_id, code, name, customer_id, manager_id, start_date, end_date, billable_rate, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [actor.companyId, p.code, p.name, p.customerId ?? null, p.managerId ?? actor.userId, p.startDate ?? null, p.endDate ?? null, p.billableRate ?? 0, p.status ?? "planning"], c);
  await setBudgets(c, actor, row.id, p.budgets ?? {});
  return row;
}

export async function setBudgets(c: pg.PoolClient, actor: Actor, projectId: number, budgets: Partial<Record<string, number>>) {
  await owned(c, "projects", actor.companyId, projectId, "Project");
  for (const [category, amount] of Object.entries(budgets)) {
    if (amount == null) continue;
    await q(`INSERT INTO project_budgets (company_id, project_id, category, amount) VALUES ($1,$2,$3,$4)
             ON CONFLICT (project_id, category) DO UPDATE SET amount = EXCLUDED.amount`, [actor.companyId, projectId, category, amount], c);
  }
}

export async function createTask(c: pg.PoolClient, actor: Actor, projectId: number, t: { title: string; description?: string; priority?: string; assigneeId?: number | null; estimateHours?: number; dueDate?: string; dependsOn?: number[] }) {
  await owned(c, "projects", actor.companyId, projectId, "Project");
  if (t.assigneeId) await owned(c, "employees", actor.companyId, t.assigneeId, "Employee");
  const row = await one(`INSERT INTO tasks (company_id, project_id, title, description, priority, assignee_id, estimate_hours, due_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [actor.companyId, projectId, t.title, t.description ?? "", t.priority ?? "medium", t.assigneeId ?? null, t.estimateHours ?? null, t.dueDate ?? null], c);
  for (const d of t.dependsOn ?? []) await addDependency(c, actor, row.id, d);
  return row;
}

/** Adds "task depends on other". Both must be in the same project, and the link may not create a cycle. */
export async function addDependency(c: pg.PoolClient, actor: Actor, taskId: number, dependsOn: number) {
  if (taskId === dependsOn) throw badRequest("A task can't depend on itself");
  const [a, b] = [await owned(c, "tasks", actor.companyId, taskId, "Task"), await owned(c, "tasks", actor.companyId, dependsOn, "Task")];
  if (a.project_id !== b.project_id) throw badRequest("Dependencies must be within one project");
  // would dependsOn (transitively) already depend on taskId?
  const cycle = await one(`WITH RECURSIVE up(id) AS (SELECT depends_on FROM task_dependencies WHERE task_id = $1
                             UNION SELECT d.depends_on FROM task_dependencies d JOIN up ON d.task_id = up.id)
                           SELECT 1 FROM up WHERE id = $2`, [dependsOn, taskId], c);
  if (cycle) throw conflict("That dependency would create a cycle");
  await q("INSERT INTO task_dependencies (company_id, task_id, depends_on) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [actor.companyId, taskId, dependsOn], c);
}

/** Updates a task. Starting or finishing it needs every task it depends on to be done. */
export async function updateTask(c: pg.PoolClient, actor: Actor, id: number, u: { status?: string; title?: string; priority?: string; assigneeId?: number | null; estimateHours?: number | null; dueDate?: string | null }) {
  const task = await owned(c, "tasks", actor.companyId, id, "Task", true);
  if (u.assigneeId) await owned(c, "employees", actor.companyId, u.assigneeId, "Employee");
  if (u.status && (u.status === "in_progress" || u.status === "done") && u.status !== task.status) {
    const open = await q("SELECT t.title FROM task_dependencies d JOIN tasks t ON t.id = d.depends_on WHERE d.task_id = $1 AND t.status <> 'done'", [id], c);
    if (open.length) throw conflict(`Blocked by unfinished task${open.length > 1 ? "s" : ""}: ${open.map((t) => t.title).join(", ")}`);
  }
  return one(`UPDATE tasks SET status = COALESCE($3, status), title = COALESCE($4, title), priority = COALESCE($5, priority),
                assignee_id = CASE WHEN $6::boolean THEN $7 ELSE assignee_id END,
                estimate_hours = CASE WHEN $8::boolean THEN $9 ELSE estimate_hours END,
                due_date = CASE WHEN $10::boolean THEN $11::date ELSE due_date END,
                completed_at = CASE WHEN COALESCE($3, status) = 'done' THEN COALESCE(completed_at, now()) ELSE NULL END
              WHERE company_id = $1 AND id = $2 RETURNING *`,
    [actor.companyId, id, u.status ?? null, u.title ?? null, u.priority ?? null, u.assigneeId !== undefined, u.assigneeId ?? null, u.estimateHours !== undefined, u.estimateHours ?? null, u.dueDate !== undefined, u.dueDate ?? null], c);
}

export async function logTime(c: pg.PoolClient, actor: Actor, t: { projectId: number; taskId?: number; employeeId: number; workDate: string; hours: number; billable?: boolean; note?: string }) {
  const p = await owned(c, "projects", actor.companyId, t.projectId, "Project");
  if (p.status === "completed" || p.status === "cancelled") throw conflict(`Project is ${p.status}`);
  await owned(c, "employees", actor.companyId, t.employeeId, "Employee");
  if (t.taskId) { const task = await owned(c, "tasks", actor.companyId, t.taskId, "Task"); if (task.project_id !== t.projectId) throw badRequest("Task belongs to another project"); }
  const day = await one("SELECT COALESCE(SUM(hours),0) AS h FROM time_entries WHERE employee_id = $1 AND work_date = $2", [t.employeeId, t.workDate], c);
  if (Number(day!.h) + t.hours > 24) throw badRequest(`That would make ${Number(day!.h) + t.hours} hours on ${t.workDate}`);
  return one("INSERT INTO time_entries (company_id, project_id, task_id, employee_id, work_date, hours, billable, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
    [actor.companyId, t.projectId, t.taskId ?? null, t.employeeId, t.workDate, t.hours, t.billable ?? true, t.note ?? ""], c);
}

/** Budget vs actual. Labor is costed at each employee's hourly salary cost; expenses are approved expenses tagged to the project. */
export async function projectFinancials(companyId: number, projectIds?: number[], db?: Db) {
  return q(`
    SELECT p.id,
           COALESCE((SELECT SUM(amount) FROM project_budgets b WHERE b.project_id = p.id),0) AS budget,
           COALESCE((SELECT json_object_agg(category, amount) FROM project_budgets b WHERE b.project_id = p.id),'{}') AS budget_by_category,
           COALESCE(t.hours,0) AS hours, COALESCE(t.labor_cost,0) AS labor_cost,
           COALESCE(t.unbilled_hours,0) AS unbilled_hours, COALESCE(t.unbilled_hours,0) * p.billable_rate AS unbilled_amount,
           COALESCE((SELECT SUM(amount) FROM expenses e WHERE e.project_id = p.id AND e.status = 'approved'),0) AS expense_cost,
           COALESCE((SELECT SUM(subtotal) FROM invoices i WHERE i.project_id = p.id AND i.status <> 'void'),0) AS billed,
           (SELECT COUNT(*)::int FROM tasks WHERE project_id = p.id) AS tasks,
           (SELECT COUNT(*)::int FROM tasks WHERE project_id = p.id AND status = 'done') AS tasks_done,
           (SELECT COUNT(*)::int FROM tasks WHERE project_id = p.id AND status <> 'done' AND due_date < CURRENT_DATE) AS tasks_overdue
      FROM projects p
      LEFT JOIN (SELECT te.project_id, SUM(te.hours) AS hours, SUM(te.hours * e.annual_salary / ${WORK_HOURS_PER_YEAR}) AS labor_cost,
                        SUM(te.hours) FILTER (WHERE te.billable AND te.invoice_id IS NULL) AS unbilled_hours
                   FROM time_entries te JOIN employees e ON e.id = te.employee_id GROUP BY te.project_id) t ON t.project_id = p.id
     WHERE p.company_id = $1 AND ($2::int[] IS NULL OR p.id = ANY($2))`, [companyId, projectIds ?? null], db);
}

/** Invoices all unbilled billable time on a project at its billable rate, one line per task. */
export async function billProject(c: pg.PoolClient, actor: Actor, projectId: number, opts: { upTo?: string; dueDays?: number; issueDate?: string } = {}) {
  const p = await owned(c, "projects", actor.companyId, projectId, "Project", true);
  if (!p.customer_id) throw badRequest("Set a customer on the project before billing it");
  if (!(p.billable_rate > 0)) throw badRequest("Set a billable rate on the project before billing it");
  const rows = await q(`SELECT COALESCE(t.title, 'General work') AS title, SUM(te.hours) AS hours, array_agg(te.id) AS ids
                          FROM time_entries te LEFT JOIN tasks t ON t.id = te.task_id
                         WHERE te.company_id = $1 AND te.project_id = $2 AND te.billable AND te.invoice_id IS NULL AND ($3::date IS NULL OR te.work_date <= $3)
                         GROUP BY 1 ORDER BY 1`, [actor.companyId, projectId, opts.upTo ?? null], c);
  if (!rows.length) throw conflict("No unbilled billable time on this project");
  const inv = await createInvoice(c, actor, {
    customerId: p.customer_id, projectId, dueDays: opts.dueDays, issueDate: opts.issueDate,
    lines: rows.map((r) => ({ description: `${p.code} · ${r.title} (${money(r.hours)} h)`, quantity: Number(r.hours), unitPrice: Number(p.billable_rate) })),
  });
  await q("UPDATE time_entries SET invoice_id = $2 WHERE id = ANY($1)", [rows.flatMap((r) => r.ids), inv.id], c);
  return inv;
}
