import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, q, tx } from "../db/pool.js";
import { requireRole } from "../lib/auth.js";
import { audit } from "../lib/audit.js";
import { conflict, notFound } from "../lib/http.js";
import { createPayrollRun, decideLeave, postPayrollRun } from "../services/hr.js";

const id = z.object({ id: z.coerce.number().int().positive() });

export default async function hrRoutes(app: FastifyInstance) {
  const read = { preHandler: requireRole("viewer") }, staff = { preHandler: requireRole("staff") }, manager = { preHandler: requireRole("manager") }, admin = { preHandler: requireRole("admin") };

  app.get("/api/hr/departments", read, async () => ({ departments: await q(`
    SELECT d.*, COUNT(e.id) FILTER (WHERE e.status <> 'terminated')::int AS headcount FROM departments d LEFT JOIN employees e ON e.department_id = d.id GROUP BY d.id ORDER BY d.name`) }));
  app.post("/api/hr/departments", manager, async (req, reply) => {
    const b = z.object({ name: z.string().min(1).max(100) }).parse(req.body);
    if (await one("SELECT 1 FROM departments WHERE name = $1", [b.name])) throw conflict("Department already exists");
    return reply.code(201).send(await one("INSERT INTO departments (name) VALUES ($1) RETURNING *", [b.name]));
  });

  // Salaries are visible to managers only; others get the directory without pay.
  app.get("/api/hr/employees", read, async (req) => {
    const rows = await q("SELECT e.*, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id ORDER BY e.name");
    const canSeePay = req.user!.role === "manager" || req.user!.role === "admin";
    return { employees: canSeePay ? rows : rows.map(({ annual_salary: _, ...r }) => r) };
  });
  const employee = z.object({ name: z.string().min(1).max(200), email: z.string().email().toLowerCase(), title: z.string().min(1).max(100),
    departmentId: z.number().int().positive().nullable().optional(), annualSalary: z.number().min(0), hiredOn: z.string().date().optional() });
  app.post("/api/hr/employees", manager, async (req, reply) => {
    const b = employee.parse(req.body);
    if (await one("SELECT 1 FROM employees WHERE email = $1", [b.email])) throw conflict("An employee with that email already exists");
    const e = await one("INSERT INTO employees (name, email, title, department_id, annual_salary, hired_on) VALUES ($1,$2,$3,$4,$5,COALESCE($6::date,CURRENT_DATE)) RETURNING *",
      [b.name, b.email, b.title, b.departmentId ?? null, b.annualSalary, b.hiredOn ?? null]);
    await audit(req.user!.email, "employee.create", b.email, {}, req.ip);
    return reply.code(201).send(e);
  });
  app.patch("/api/hr/employees/:id", manager, async (req) => {
    const { id: empId } = id.parse(req.params);
    const b = employee.partial().extend({ status: z.enum(["active", "on_leave", "terminated"]).optional() }).parse(req.body);
    const e = await one(`UPDATE employees SET name = COALESCE($2,name), title = COALESCE($3,title), department_id = COALESCE($4,department_id),
                           annual_salary = COALESCE($5,annual_salary), status = COALESCE($6,status) WHERE id = $1 RETURNING *`,
      [empId, b.name ?? null, b.title ?? null, b.departmentId ?? null, b.annualSalary ?? null, b.status ?? null]);
    if (!e) throw notFound("Employee not found");
    await audit(req.user!.email, "employee.update", e.email, b, req.ip);
    return e;
  });

  app.get("/api/hr/leave", read, async () => ({ requests: await q(`
    SELECT l.*, e.name AS employee, (l.end_date - l.start_date + 1) AS days FROM leave_requests l JOIN employees e ON e.id = l.employee_id
     ORDER BY (l.status = 'pending') DESC, l.start_date DESC LIMIT 300`) }));
  app.post("/api/hr/leave", staff, async (req, reply) => {
    const b = z.object({ employeeId: z.number().int().positive(), kind: z.enum(["vacation", "sick", "unpaid", "other"]), startDate: z.string().date(), endDate: z.string().date(), reason: z.string().max(500).default("") })
      .refine((v) => v.endDate >= v.startDate, { message: "endDate must not be before startDate", path: ["endDate"] }).parse(req.body);
    if (!(await one("SELECT 1 FROM employees WHERE id = $1", [b.employeeId]))) throw notFound("Employee not found");
    return reply.code(201).send(await one("INSERT INTO leave_requests (employee_id, kind, start_date, end_date, reason) VALUES ($1,$2,$3,$4,$5) RETURNING *", [b.employeeId, b.kind, b.startDate, b.endDate, b.reason]));
  });
  app.post("/api/hr/leave/:id/decision", manager, async (req) => {
    const { id: lrId } = id.parse(req.params);
    const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
    const lr = await tx((c) => decideLeave(c, lrId, approve, req.user!.email));
    await audit(req.user!.email, approve ? "leave.approve" : "leave.reject", `leave:${lrId}`, {}, req.ip);
    return lr;
  });

  app.get("/api/hr/payroll", manager, async () => ({ runs: await q("SELECT r.*, (SELECT COUNT(*)::int FROM payslips p WHERE p.run_id = r.id) AS employees FROM payroll_runs r ORDER BY period DESC") }));
  app.get("/api/hr/payroll/:id", manager, async (req) => {
    const { id: runId } = id.parse(req.params);
    const run = await one("SELECT * FROM payroll_runs WHERE id = $1", [runId]);
    if (!run) throw notFound("Payroll run not found");
    return { ...run, payslips: await q("SELECT p.*, e.name, e.title FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE run_id = $1 ORDER BY e.name", [runId]) };
  });
  app.post("/api/hr/payroll", manager, async (req, reply) => {
    const { period } = z.object({ period: z.string() }).parse(req.body);
    const run = await tx((c) => createPayrollRun(c, period, req.user!.email));
    await audit(req.user!.email, "payroll.create", period, { gross: run.gross }, req.ip);
    return reply.code(201).send(run);
  });
  app.post("/api/hr/payroll/:id/post", admin, async (req) => {
    const { id: runId } = id.parse(req.params);
    await tx((c) => postPayrollRun(c, runId, req.user!.email));
    await audit(req.user!.email, "payroll.post", `payroll:${runId}`, {}, req.ip);
    return { ok: true };
  });
}
