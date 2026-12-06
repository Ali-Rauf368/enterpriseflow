import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, q } from "../db/pool.js";
import { can, requirePerm } from "../lib/auth.js";
import { notFound, owned } from "../lib/http.js";
import { change, idOf, positiveId } from "../lib/route.js";
import { addDependency, billProject, BUDGET_CATEGORIES, createProject, createTask, logTime, projectFinancials, setBudgets, updateTask } from "../services/projects.js";

const budgets = z.object(Object.fromEntries(BUDGET_CATEGORIES.map((k) => [k, z.number().min(0).optional()]))).partial();
const STATUSES = ["planning", "active", "on_hold", "completed", "cancelled"] as const;

export default async function projectRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePerm("projects.read") }, write = { preHandler: requirePerm("projects.write") }, manage = { preHandler: requirePerm("projects.manage") };

  app.get("/api/projects", read, async (req) => {
    const cid = req.ctx!.companyId;
    const [projects, fin] = await Promise.all([
      q("SELECT p.*, c.name AS customer, u.name AS manager FROM projects p LEFT JOIN customers c ON c.id = p.customer_id LEFT JOIN users u ON u.id = p.manager_id WHERE p.company_id = $1 ORDER BY p.status = 'active' DESC, p.code", [cid]),
      projectFinancials(cid),
    ]);
    const byId = new Map(fin.map((f) => [f.id, f]));
    // cost figures are derived from salaries; hide them without hr.salary
    const showCost = can(req.ctx, "hr.salary") || can(req.ctx, "projects.manage");
    return { projects: projects.map((p) => { const f = byId.get(p.id) ?? {}; if (!showCost) { delete f.labor_cost; } return { ...p, ...f }; }) };
  });
  app.post("/api/projects", manage, async (req, reply) => {
    const b = z.object({ code: z.string().min(1).max(20).toUpperCase(), name: z.string().min(1).max(200), customerId: positiveId.optional(), startDate: z.string().date().optional(), endDate: z.string().date().optional(),
      billableRate: z.number().min(0).default(0), status: z.enum(STATUSES).default("planning"), budgets: budgets.optional() }).parse(req.body);
    return reply.code(201).send(await change(req, "project.create", (c, a) => createProject(c, a, b), b.code));
  });
  app.get("/api/projects/:id", read, async (req) => {
    const id = idOf(req), cid = req.ctx!.companyId;
    const p = await one("SELECT p.*, c.name AS customer, u.name AS manager FROM projects p LEFT JOIN customers c ON c.id = p.customer_id LEFT JOIN users u ON u.id = p.manager_id WHERE p.company_id = $1 AND p.id = $2", [cid, id]);
    if (!p) throw notFound("Project not found");
    const [[fin], tasks, time, budgetsRows] = await Promise.all([
      projectFinancials(cid, [id]),
      q(`SELECT t.*, e.name AS assignee, ARRAY(SELECT depends_on FROM task_dependencies WHERE task_id = t.id) AS depends_on,
                COALESCE((SELECT SUM(hours) FROM time_entries WHERE task_id = t.id),0) AS logged_hours,
                EXISTS (SELECT 1 FROM task_dependencies d JOIN tasks x ON x.id = d.depends_on WHERE d.task_id = t.id AND x.status <> 'done') AS waiting
           FROM tasks t LEFT JOIN employees e ON e.id = t.assignee_id WHERE t.project_id = $1
          ORDER BY CASE t.status WHEN 'in_progress' THEN 0 WHEN 'blocked' THEN 1 WHEN 'todo' THEN 2 ELSE 3 END, t.due_date NULLS LAST, t.id`, [id]),
      q("SELECT te.*, e.name AS employee, t.title AS task FROM time_entries te JOIN employees e ON e.id = te.employee_id LEFT JOIN tasks t ON t.id = te.task_id WHERE te.project_id = $1 ORDER BY te.work_date DESC, te.id DESC LIMIT 200", [id]),
      q("SELECT category, amount FROM project_budgets WHERE project_id = $1", [id]),
    ]);
    return { ...p, ...fin, tasks, time, budgets: budgetsRows };
  });
  app.patch("/api/projects/:id", manage, async (req) => {
    const id = idOf(req);
    const b = z.object({ name: z.string().min(1).max(200).optional(), status: z.enum(STATUSES).optional(), billableRate: z.number().min(0).optional(), endDate: z.string().date().nullable().optional(), budgets: budgets.optional() }).parse(req.body);
    return change(req, "project.update", async (c, a) => {
      await owned(c, "projects", a.companyId, id, "Project", true);
      if (b.budgets) await setBudgets(c, a, id, b.budgets);
      return one(`UPDATE projects SET name = COALESCE($3,name), status = COALESCE($4,status), billable_rate = COALESCE($5,billable_rate),
                    end_date = CASE WHEN $6::boolean THEN $7::date ELSE end_date END WHERE company_id = $1 AND id = $2 RETURNING *`,
        [a.companyId, id, b.name ?? null, b.status ?? null, b.billableRate ?? null, b.endDate !== undefined, b.endDate ?? null], c);
    }, `project:${id}`, b);
  });
  app.post("/api/projects/:id/bill", manage, async (req, reply) => {
    const id = idOf(req);
    const b = z.object({ upTo: z.string().date().optional(), dueDays: z.number().int().min(0).max(365).optional() }).parse(req.body ?? {});
    return reply.code(201).send(await change(req, "project.bill", (c, a) => billProject(c, a, id, b), (r) => r.number));
  });

  // ── tasks ──
  app.get("/api/projects/my-tasks", read, async (req) => ({ tasks: await q(`SELECT t.*, p.code AS project FROM tasks t JOIN projects p ON p.id = t.project_id JOIN employees e ON e.id = t.assignee_id
    WHERE t.company_id = $1 AND e.user_id = $2 AND t.status <> 'done' ORDER BY t.due_date NULLS LAST`, [req.ctx!.companyId, req.ctx!.userId]) }));
  app.post("/api/projects/:id/tasks", write, async (req, reply) => {
    const id = idOf(req);
    const b = z.object({ title: z.string().min(1).max(200), description: z.string().max(4000).optional(), priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
      assigneeId: positiveId.nullable().optional(), estimateHours: z.number().min(0).max(10000).optional(), dueDate: z.string().date().optional(), dependsOn: z.array(positiveId).max(20).optional() }).parse(req.body);
    return reply.code(201).send(await change(req, "task.create", (c, a) => createTask(c, a, id, b), (t) => `task:${t.id}`));
  });
  app.patch("/api/projects/tasks/:id", write, async (req) => {
    const id = idOf(req);
    const b = z.object({ status: z.enum(["todo", "in_progress", "blocked", "done"]).optional(), title: z.string().min(1).max(200).optional(), priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
      assigneeId: positiveId.nullable().optional(), estimateHours: z.number().min(0).nullable().optional(), dueDate: z.string().date().nullable().optional() }).parse(req.body);
    return change(req, "task.update", (c, a) => updateTask(c, a, id, b), `task:${id}`, b);
  });
  app.post("/api/projects/tasks/:id/dependencies", write, async (req, reply) => {
    const id = idOf(req);
    const { dependsOn } = z.object({ dependsOn: positiveId }).parse(req.body);
    await change(req, "task.depend", (c, a) => addDependency(c, a, id, dependsOn), `task:${id}`, { dependsOn });
    return reply.code(201).send({ ok: true });
  });
  app.delete("/api/projects/tasks/:id/dependencies/:dep", write, async (req) => {
    const { id, dep } = z.object({ id: z.coerce.number().int(), dep: z.coerce.number().int() }).parse(req.params);
    await q("DELETE FROM task_dependencies WHERE company_id = $1 AND task_id = $2 AND depends_on = $3", [req.ctx!.companyId, id, dep]);
    return { ok: true };
  });

  // ── time ──
  app.post("/api/projects/:id/time", write, async (req, reply) => {
    const id = idOf(req);
    const b = z.object({ taskId: positiveId.optional(), employeeId: positiveId, workDate: z.string().date(), hours: z.number().positive().max(24), billable: z.boolean().default(true), note: z.string().max(500).default("") }).parse(req.body);
    return reply.code(201).send(await change(req, "time.log", (c, a) => logTime(c, a, { ...b, projectId: id }), `project:${id}`, { hours: b.hours }));
  });
}
