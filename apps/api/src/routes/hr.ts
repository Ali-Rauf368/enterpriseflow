import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, q } from "../db/pool.js";
import { can, requirePerm } from "../lib/auth.js";
import { conflict, forbidden, notFound } from "../lib/http.js";
import { change, idOf, positiveId } from "../lib/route.js";
import { cancelLeave, createPayrollRun, postPayrollRun, recordAttendance, requestLeave } from "../services/hr.js";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM");

export default async function hrRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePerm("hr.read") }, write = { preHandler: requirePerm("hr.write") }, manage = { preHandler: requirePerm("hr.manage") };

  app.get("/api/hr/departments", read, async (req) => ({ departments: await q(`
    SELECT d.*, COUNT(e.id) FILTER (WHERE e.status <> 'terminated')::int AS headcount FROM departments d LEFT JOIN employees e ON e.department_id = d.id WHERE d.company_id = $1 GROUP BY d.id ORDER BY d.name`, [req.ctx!.companyId]) }));
  app.post("/api/hr/departments", manage, async (req, reply) => {
    const b = z.object({ name: z.string().min(1).max(100) }).parse(req.body);
    return reply.code(201).send(await change(req, "department.create", async (c, a) => {
      if (await one("SELECT 1 FROM departments WHERE company_id = $1 AND name = $2", [a.companyId, b.name], c)) throw conflict("Department already exists");
      return one("INSERT INTO departments (company_id, name) VALUES ($1,$2) RETURNING *", [a.companyId, b.name], c);
    }, b.name));
  });

  // Salaries only reach people with hr.salary.
  app.get("/api/hr/employees", read, async (req) => {
    const rows = await q("SELECT e.*, d.name AS department FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.company_id = $1 ORDER BY e.name", [req.ctx!.companyId]);
    return { employees: can(req.ctx, "hr.salary") ? rows : rows.map(({ annual_salary: _, ...r }) => r) };
  });
  const employee = z.object({ name: z.string().min(1).max(200), email: z.string().email().toLowerCase(), title: z.string().min(1).max(100),
    departmentId: positiveId.nullable().optional(), annualSalary: z.number().min(0), hiredOn: z.string().date().optional() });
  app.post("/api/hr/employees", { preHandler: requirePerm("hr.manage", "hr.salary") }, async (req, reply) => {
    const b = employee.parse(req.body);
    return reply.code(201).send(await change(req, "employee.create", async (c, a) => {
      if (await one("SELECT 1 FROM employees WHERE company_id = $1 AND email = $2", [a.companyId, b.email], c)) throw conflict("An employee with that email already exists");
      if (b.departmentId && !(await one("SELECT 1 FROM departments WHERE company_id = $1 AND id = $2", [a.companyId, b.departmentId], c))) throw notFound("Department not found");
      const user = await one("SELECT id FROM users WHERE email = $1", [b.email], c);
      return one("INSERT INTO employees (company_id, user_id, name, email, title, department_id, annual_salary, hired_on) VALUES ($1,$2,$3,$4,$5,$6,$7,COALESCE($8::date,CURRENT_DATE)) RETURNING *",
        [a.companyId, user?.id ?? null, b.name, b.email, b.title, b.departmentId ?? null, b.annualSalary, b.hiredOn ?? null], c);
    }, b.email));
  });
  app.patch("/api/hr/employees/:id", manage, async (req) => {
    const id = idOf(req);
    const b = employee.partial().omit({ email: true }).extend({ status: z.enum(["active", "on_leave", "terminated"]).optional() }).parse(req.body);
    if (b.annualSalary !== undefined && !can(req.ctx, "hr.salary")) throw forbidden("Changing salaries needs the hr.salary permission");
    return change(req, "employee.update", async (c, a) => {
      if (b.departmentId && !(await one("SELECT 1 FROM departments WHERE company_id = $1 AND id = $2", [a.companyId, b.departmentId], c))) throw notFound("Department not found");
      const e = await one(`UPDATE employees SET name = COALESCE($3,name), title = COALESCE($4,title), department_id = CASE WHEN $5::boolean THEN $6 ELSE department_id END,
                             annual_salary = COALESCE($7,annual_salary), status = COALESCE($8,status) WHERE company_id = $1 AND id = $2 RETURNING *`,
        [a.companyId, id, b.name ?? null, b.title ?? null, b.departmentId !== undefined, b.departmentId ?? null, b.annualSalary ?? null, b.status ?? null], c);
      if (!e) throw notFound("Employee not found");
      return e;
    }, `employee:${id}`, b);
  });

  // ── attendance ──
  app.get("/api/hr/attendance", read, async (req) => {
    const { from, to } = z.object({ from: z.string().date(), to: z.string().date() }).parse(req.query);
    return {
      attendance: await q(`SELECT a.*, e.name AS employee FROM attendance a JOIN employees e ON e.id = a.employee_id WHERE a.company_id = $1 AND a.work_date BETWEEN $2 AND $3 ORDER BY a.work_date, e.name`, [req.ctx!.companyId, from, to]),
      summary: await q(`SELECT e.id AS employee_id, e.name, COUNT(*) FILTER (WHERE a.status IN ('present','remote','half_day'))::int AS days_worked,
                               COUNT(*) FILTER (WHERE a.status = 'absent')::int AS absences, COUNT(*) FILTER (WHERE a.status = 'leave')::int AS leave_days, COALESCE(SUM(a.hours),0) AS hours
                          FROM employees e LEFT JOIN attendance a ON a.employee_id = e.id AND a.work_date BETWEEN $2 AND $3
                         WHERE e.company_id = $1 AND e.status <> 'terminated' GROUP BY e.id ORDER BY e.name`, [req.ctx!.companyId, from, to]),
    };
  });
  app.post("/api/hr/attendance", write, async (req, reply) => {
    const b = z.object({ employeeId: positiveId, workDate: z.string().date(), status: z.enum(["present", "remote", "absent", "half_day", "leave"]),
      checkIn: time.nullable().optional(), checkOut: time.nullable().optional(), hours: z.number().min(0).max(24).optional() }).parse(req.body);
    return reply.code(201).send(await change(req, "attendance.record", (c, a) => recordAttendance(c, a, b), `employee:${b.employeeId}`, { date: b.workDate, status: b.status }));
  });

  // ── leave ──
  app.get("/api/hr/leave", read, async (req) => ({ requests: await q(`
    SELECT l.*, e.name AS employee, (l.end_date - l.start_date + 1) AS days,
           (SELECT json_build_object('id', i.id, 'status', i.status, 'history', i.history) FROM workflow_instances i WHERE i.entity_type = 'leave_request' AND i.entity_id = l.id ORDER BY i.id DESC LIMIT 1) AS approval
      FROM leave_requests l JOIN employees e ON e.id = l.employee_id
     WHERE l.company_id = $1 ORDER BY (l.status = 'pending') DESC, l.start_date DESC LIMIT 300`, [req.ctx!.companyId]) }));
  app.post("/api/hr/leave", write, async (req, reply) => {
    const b = z.object({ employeeId: positiveId, kind: z.enum(["vacation", "sick", "unpaid", "other"]), startDate: z.string().date(), endDate: z.string().date(), reason: z.string().max(500).default("") })
      .refine((v) => v.endDate >= v.startDate, { message: "endDate must not be before startDate", path: ["endDate"] }).parse(req.body);
    return reply.code(201).send(await change(req, "leave.request", (c, a) => requestLeave(c, a, b), (r) => `leave:${r.id}`));
  });
  app.post("/api/hr/leave/:id/cancel", write, async (req) => {
    const id = idOf(req);
    await change(req, "leave.cancel", (c, a) => cancelLeave(c, a, id), `leave:${id}`);
    return { ok: true };
  });

  // ── payroll ──
  const payroll = { preHandler: requirePerm("payroll.manage") };
  app.get("/api/hr/payroll", payroll, async (req) => ({ runs: await q("SELECT r.*, (SELECT COUNT(*)::int FROM payroll_records p WHERE p.run_id = r.id) AS employees FROM payroll_runs r WHERE r.company_id = $1 ORDER BY period DESC", [req.ctx!.companyId]) }));
  app.get("/api/hr/payroll/:id", payroll, async (req) => {
    const id = idOf(req);
    const run = await one("SELECT * FROM payroll_runs WHERE company_id = $1 AND id = $2", [req.ctx!.companyId, id]);
    if (!run) throw notFound("Payroll run not found");
    return { ...run, records: await q("SELECT p.*, e.name, e.title FROM payroll_records p JOIN employees e ON e.id = p.employee_id WHERE run_id = $1 ORDER BY e.name", [id]) };
  });
  app.post("/api/hr/payroll", payroll, async (req, reply) => {
    const { period } = z.object({ period: z.string() }).parse(req.body);
    return reply.code(201).send(await change(req, "payroll.create", (c, a) => createPayrollRun(c, a, period), period));
  });
  app.post("/api/hr/payroll/:id/post", { preHandler: requirePerm("payroll.post") }, async (req) => {
    const id = idOf(req);
    await change(req, "payroll.post", (c, a) => postPayrollRun(c, a, id), `payroll:${id}`);
    return { ok: true };
  });
}
