import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import bcrypt from "bcryptjs";
import { one, pool, q, tx } from "./pool.js";
import { migrate } from "./migrate.js";
import type { Actor } from "../lib/auth.js";
import { decide } from "../lib/workflows.js";
import { ACCOUNTS as A, postEntry } from "../services/ledger.js";
import { addStock, createPurchaseOrder, receivePurchaseOrder } from "../services/inventory.js";
import { createInvoice, recordPayment, submitExpense } from "../services/finance.js";
import { createPayrollRun, postPayrollRun, recordAttendance, requestLeave, workdays } from "../services/hr.js";
import { convertLead, createQuotation, moveOpportunity, transitionQuotation } from "../services/crm.js";
import { addDependency, billProject, createProject, createTask, logTime, updateTask } from "../services/projects.js";
import { setupCompany } from "../services/system.js";

export const DEMO_PASSWORD = "enterpriseflow-demo";
/** Demo people; each belongs to both Northwind companies with this role. */
export const DEMO_USERS = [
  ["admin@enterpriseflow.dev", "Avery Admin", "admin"],
  ["manager@enterpriseflow.dev", "Morgan Manager", "manager"],
  ["staff@enterpriseflow.dev", "Sam Staff", "staff"],
  ["viewer@enterpriseflow.dev", "Vic Viewer", "viewer"],
  ["accountant@enterpriseflow.dev", "Ari Accountant", "accountant"],
] as const;
export const OTHER_TENANT_ADMIN = "admin@contoso.example";

type Who = Actor & { role: string };

/** Deterministic pseudo-random numbers so every fresh database looks the same. */
function rng(seed = 42) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Decides a pending approval step by step with the given people, as a real team would. */
async function approveAll(c: pg.PoolClient, companyId: number, entityType: string, entityId: number, approvers: Who[], reject = false) {
  for (const who of approvers) {
    const inst = await one("SELECT id FROM workflow_instances WHERE company_id = $1 AND entity_type = $2 AND entity_id = $3 AND status = 'pending'", [companyId, entityType, entityId], c);
    if (!inst) return;
    await decide(c, who, inst.id, !reject, reject ? "Not in this quarter's budget" : "");
  }
}

/**
 * Loads demo data into an empty database. Returns false when users already exist.
 * Everything goes through the same services the API uses, so ledgers balance and approvals are real.
 */
export async function seed({ force = false } = {}) {
  if (!force && (await one("SELECT 1 FROM users LIMIT 1"))) return false;
  const rand = rng();
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const today = new Date();
  const monthStart = (back: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1));
  const day = (back: number, d: number) => { const x = monthStart(back); x.setUTCDate(d); return x > today ? new Date(today) : x; };
  const daysAgo = (n: number) => iso(new Date(today.getTime() - n * 86400e3));
  const users: Record<string, number> = {};
  const asUser = (co: number, key: string): Who => ({ companyId: co, userId: users[key], email: DEMO_USERS.find((u) => u[2] === key)![0], role: key });

  await tx(async (c) => {
    // ── identity ──
    const tenant = await one("INSERT INTO tenants (name, slug) VALUES ('Northwind Group','northwind') RETURNING id", [], c);
    const trading = await one("INSERT INTO companies (tenant_id, name) VALUES ($1,'Northwind Trading') RETURNING id", [tenant.id], c);
    const services = await one("INSERT INTO companies (tenant_id, name) VALUES ($1,'Northwind Services') RETURNING id", [tenant.id], c);
    await setupCompany(c, trading.id, 0.08);
    await setupCompany(c, services.id, 0.08);
    // a tenant-defined role: finance work plus approvals, nothing else
    const acct = await one("INSERT INTO roles (tenant_id, key, name, description) VALUES ($1,'accountant','Accountant','Finance and reports; approves expenses') RETURNING id", [tenant.id], c);
    for (const p of ["bi.read", "finance.read", "finance.write", "finance.post", "finance.settings", "crm.read", "inventory.read", "projects.read", "approvals.decide", "audit.read"])
      await q("INSERT INTO role_permissions (role_id, permission_code) VALUES ($1,$2)", [acct.id, p], c);
    // in the trading company, expenses are approved by finance rather than by a manager
    await q(`UPDATE workflow_steps s SET role_key = 'accountant', name = 'Finance approval' FROM approval_workflows w
              WHERE w.id = s.workflow_id AND w.company_id = $1 AND w.entity_type = 'expense'`, [trading.id], c);
    const roleId = async (key: string) => (await one("SELECT id FROM roles WHERE key = $1 AND (tenant_id IS NULL OR tenant_id = $2)", [key, tenant.id], c)).id;
    for (const [email, name, key] of DEMO_USERS) {
      users[key] = (await one("INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) RETURNING id", [email, name, hash], c)).id;
      for (const co of [trading.id, services.id]) await q("INSERT INTO memberships (user_id, company_id, role_id) VALUES ($1,$2,$3)", [users[key], co, await roleId(key)], c);
    }

    // a second, unrelated tenant: none of its data is visible to Northwind and vice versa
    const contoso = await one("INSERT INTO tenants (name, slug) VALUES ('Contoso Ltd','contoso') RETURNING id", [], c);
    const contosoCo = await one("INSERT INTO companies (tenant_id, name) VALUES ($1,'Contoso Ltd') RETURNING id", [contoso.id], c);
    await setupCompany(c, contosoCo.id, 0.2);
    const cu = await one("INSERT INTO users (email, name, password_hash) VALUES ($1,'Casey Contoso',$2) RETURNING id", [OTHER_TENANT_ADMIN, hash], c);
    await q("INSERT INTO memberships (user_id, company_id, role_id) VALUES ($1,$2,$3)", [cu.id, contosoCo.id, await roleId("admin")], c);
    await q("INSERT INTO customers (company_id, name, email) VALUES ($1,'Contoso private customer','ap@private.example')", [contosoCo.id], c);

    await seedTrading(c, trading.id);
    await seedServices(c, services.id);
  });
  return true;

  // ═══════════════ Northwind Trading: hardware wholesaler ═══════════════
  async function seedTrading(c: pg.PoolClient, co: number) {
    const admin = asUser(co, "admin"), manager = asUser(co, "manager"), clerk = asUser(co, "staff"), accountant = asUser(co, "accountant");
    const start = monthStart(12);
    await postEntry(c, co, { memo: "Owner investment", date: iso(start), lines: [{ account: A.cash, debit: 750_000 }, { account: A.equity, credit: 750_000 }] });

    const main = (await one("INSERT INTO warehouses (company_id, code, name) VALUES ($1,'MAIN','Main Distribution Center') RETURNING id", [co], c)).id;
    const east = (await one("INSERT INTO warehouses (company_id, code, name) VALUES ($1,'EAST','East Coast Depot') RETURNING id", [co], c)).id;
    const products = [];
    for (const [sku, name, cost, price, reorder] of [
      ["LAP-14", "Laptop 14\"", 620, 1049, 60], ["LAP-16", "Laptop 16\" Pro", 980, 1699, 40], ["MON-27", "27\" 4K Monitor", 210, 399, 80],
      ["DOCK-USB", "USB-C Dock", 58, 139, 120], ["KB-MECH", "Mechanical Keyboard", 41, 99, 150], ["MS-ERG", "Ergonomic Mouse", 19, 55, 200],
      ["HDST-BT", "Bluetooth Headset", 64, 149, 100], ["CAM-HD", "HD Webcam", 33, 85, 100], ["CHAIR-ERG", "Ergonomic Chair", 180, 379, 40], ["DESK-SIT", "Sit-Stand Desk", 260, 589, 30],
    ] as const) products.push(await one("INSERT INTO products (company_id, sku, name, unit_cost, unit_price, reorder_level) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *", [co, sku, name, cost, Math.round(price * 1.1) - 1, reorder], c));
    let opening = 0;
    for (const p of products) { const n = Math.round(p.reorder_level * 2); await addStock(c, co, p.id, main, n, "adjustment", "opening stock", iso(start)); opening += n * p.unit_cost; }
    await postEntry(c, co, { memo: "Opening stock", date: iso(start), lines: [{ account: A.inventory, debit: opening }, { account: A.cash, credit: opening }] });

    const suppliers: number[] = [];
    for (const n of ["Northwind Components", "Contoso Hardware", "Fabrikam Furniture", "Tailspin Peripherals"]) suppliers.push((await one("INSERT INTO suppliers (company_id, name, email) VALUES ($1,$2,$3) RETURNING id", [co, n, `orders@${n.split(" ")[0].toLowerCase()}.example`], c)).id);
    const customers: number[] = [];
    for (const n of ["Acme Corp", "Globex", "Initech", "Umbrella Health", "Stark Logistics", "Wayne Analytics", "Hooli", "Pied Piper", "Vandelay Imports", "Soylent Foods"])
      customers.push((await one("INSERT INTO customers (company_id, name, email) VALUES ($1,$2,$3) RETURNING id", [co, n, `ap@${n.split(" ")[0].toLowerCase()}.example`], c)).id);

    const emps = await seedPeople(c, co, [
      ["Priya Natarajan", "Head of Product", "Product", 165000, 12], ["Grace Okafor", "Head of Sales", "Sales", 150000, 12], ["Liam Chen", "Account Executive", "Sales", 95000, 12],
      ["Sofia Rossi", "Account Executive", "Sales", 92000, 9], ["Noah Williams", "Sales Development Rep", "Sales", 68000, 4], ["Amara Mensah", "Operations Lead", "Operations", 105000, 12],
      ["Jonas Becker", "Warehouse Supervisor", "Operations", 72000, 12], ["Mei Tanaka", "Logistics Coordinator", "Operations", 64000, 10], ["Fatima Haddad", "Controller", "Finance", 128000, 12],
      ["Oliver Brown", "Accountant", "Finance", 82000, 12], ["Chloe Martin", "People Partner", "People", 88000, 11], ["Ethan Park", "Recruiter", "People", 74000, 3],
      ["Diego Alvarez", "IT Engineer", "Product", 118000, 12], ["Hana Kim", "Implementation Specialist", "Product", 98000, 8], ["Tomás Silva", "Support Engineer", "Product", 76000, 6],
    ]);

    for (let back = 11; back >= 0; back--) {
      const current = back === 0;
      // restock: each warehouse orders what has fallen below twice its reorder level; approvals run through the workflow
      for (const wh of [main, east]) {
        if (current && today.getUTCDate() < 3) break;
        const share = wh === main ? 0.75 : 0.25;
        const levels = await q("SELECT p.id, p.reorder_level, COALESCE(s.quantity,0) AS qty FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id AND s.warehouse_id = $2 WHERE p.company_id = $1", [co, wh], c);
        const lines = levels.filter((p) => p.qty < p.reorder_level * 2 * share).map((p) => ({ productId: p.id, quantity: Math.round(p.reorder_level * 3.5 * share - p.qty) }));
        if (!lines.length) continue;
        const po = await createPurchaseOrder(c, clerk, { supplierId: pick(suppliers), warehouseId: wh, lines });
        await q("UPDATE purchase_orders SET created_at = $2 WHERE id = $1", [po.id, day(back, 1)], c);
        await approveAll(c, co, "purchase_order", po.id, [manager, admin]);
        await receivePurchaseOrder(c, clerk, po.id, iso(day(back, 3)));
        if (!current) await postEntry(c, co, { memo: `Supplier payment ${po.number}`, date: iso(day(back - 1, 10)), by: manager.email, lines: [{ account: A.payable, debit: po.total }, { account: A.cash, credit: po.total }] });
      }
      // sales grow through the year
      const full = 18 + Math.round((11 - back) * 1.1 + rand() * 5);
      const n = current ? Math.round((full * today.getUTCDate()) / 30) : full;
      for (let i = 0; i < n; i++) {
        const date = day(back, 1 + Math.floor(rand() * (current ? today.getUTCDate() : 28)));
        const stockWh = rand() < 0.75 ? main : east;
        const avail = await q("SELECT p.id, s.quantity FROM products p JOIN stock_levels s ON s.product_id = p.id AND s.warehouse_id = $1 WHERE s.quantity >= 6", [stockWh], c);
        if (!avail.length) continue;
        const chosen = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(avail)))];
        const lines: { productId?: number; description?: string; quantity: number; unitPrice?: number }[] =
          chosen.map((p) => ({ productId: p.id, quantity: Math.max(1, Math.min(Math.floor(p.quantity / 4), 3 + Math.floor(rand() * 22))) }));
        if (rand() < 0.3) lines.push({ description: "Setup & onboarding services", quantity: 1, unitPrice: 500 + Math.round(rand() * 20) * 100 });
        const inv = await createInvoice(c, clerk, { customerId: pick(customers), warehouseId: stockWh, issueDate: iso(date), dueDays: pick([15, 30, 30, 45]), lines });
        const r = rand();
        const payDate = (d: number) => iso(new Date(Math.min(date.getTime() + d * 86400e3, today.getTime())));
        if (back >= 2 ? r < 0.94 : back === 1 ? r < 0.55 : r < 0.15) await recordPayment(c, clerk, inv.id, inv.total, payDate(10 + Math.floor(rand() * 30)));
        else if (r < 0.97 && back >= 1) await recordPayment(c, clerk, inv.id, Math.round(inv.total * 0.4), payDate(20));
      }
      // sales tax collected is remitted the following month
      if (!current) {
        const tax = await one(`SELECT COALESCE(SUM(l.credit - l.debit),0) AS owed FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.company_id = $1 AND a.code = '2200'`, [co], c);
        if (tax.owed > 0) await postEntry(c, co, { memo: `Sales tax remittance ${iso(monthStart(back)).slice(0, 7)}`, date: iso(day(back - 1, 20)), by: accountant.email, lines: [{ account: A.salesTax, debit: tax.owed }, { account: A.cash, credit: tax.owed }] });
      }
      // overheads: rent by journal; other costs as expenses through approval (one rejected now and then)
      await postEntry(c, co, { memo: "Office & warehouse rent", date: iso(day(back, 1)), by: manager.email, lines: [{ account: "6100", debit: 14_500 }, { account: A.cash, credit: 14_500 }] });
      for (const [account, desc, base] of [["6400", "Software subscriptions", 3200], ["6200", "Customer visits", 1400], ["6300", "Trade marketing", 2600], ["6500", "Office supplies", 180]] as const) {
        if (current && today.getUTCDate() < 8) break;
        const amount = Math.round(base * (0.7 + rand() * 0.6));
        const e = await submitExpense(c, clerk, { accountCode: account, description: desc, amount, incurredOn: iso(day(back, 6 + Math.floor(rand() * 18))) });
        if (e.status === "pending_approval" && !(current && rand() < 0.6)) await approveAll(c, co, "expense", e.id, [accountant], rand() < 0.05);
      }
      await payroll(c, co, back, manager, admin);
    }

    await seedCrm(c, co, customers, products, main, clerk, manager);
    await seedHrActivity(c, co, emps, clerk, manager);
    // a large order waiting for the executive step, and one waiting for a manager
    const big = await createPurchaseOrder(c, clerk, { supplierId: suppliers[0], warehouseId: main, lines: [{ productId: products[1].id, quantity: 60 }] });
    await approveAll(c, co, "purchase_order", big.id, [manager]);
    await createPurchaseOrder(c, clerk, { supplierId: suppliers[2], warehouseId: east, lines: [{ productId: products[8].id, quantity: 20 }, { productId: products[9].id, quantity: 15 }] });

    // one internal project in the trading company
    const proj = await createProject(c, manager, { code: "WMS", name: "Warehouse management rollout", status: "active", startDate: daysAgo(50), endDate: daysAgo(-40), budgets: { labor: 60_000, materials: 15_000 } });
    const t1 = await createTask(c, manager, proj.id, { title: "Barcode scanners for EAST", assigneeId: emps[6], estimateHours: 16, dueDate: daysAgo(20) });
    const t2 = await createTask(c, manager, proj.id, { title: "Bin locations in MAIN", assigneeId: emps[5], estimateHours: 40, dueDate: daysAgo(5) });
    await createTask(c, manager, proj.id, { title: "Go-live and training", assigneeId: emps[13], estimateHours: 24, dueDate: daysAgo(-20), dependsOn: [t1.id, t2.id] });
    await updateTask(c, manager, t1.id, { status: "done" });
    await updateTask(c, manager, t2.id, { status: "in_progress" });
    for (let d = 45; d > 1; d -= 3) await logTime(c, clerk, { projectId: proj.id, taskId: d > 25 ? t1.id : t2.id, employeeId: d > 25 ? emps[6] : emps[5], workDate: daysAgo(d), hours: 3 + Math.round(rand() * 4), billable: false });
  }

  // ═══════════════ Northwind Services: consulting ═══════════════
  async function seedServices(c: pg.PoolClient, co: number) {
    const admin = asUser(co, "admin"), manager = asUser(co, "manager"), clerk = asUser(co, "staff");
    await postEntry(c, co, { memo: "Owner investment", date: iso(monthStart(7)), lines: [{ account: A.cash, debit: 300_000 }, { account: A.equity, credit: 300_000 }] });
    const emps = await seedPeople(c, co, [
      ["Rafael Ortiz", "Principal Consultant", "Delivery", 160000, 7], ["Ines Dubois", "Senior Consultant", "Delivery", 128000, 7], ["Kofi Asante", "Consultant", "Delivery", 102000, 7],
      ["Lena Vogel", "Consultant", "Delivery", 98000, 5], ["Arjun Mehta", "Data Engineer", "Delivery", 115000, 6], ["Nora Lindqvist", "Engagement Manager", "Client Services", 120000, 7],
    ]);
    const clients: number[] = [];
    for (const n of ["Globex", "Umbrella Health", "Wayne Analytics", "Massive Dynamic"]) clients.push((await one("INSERT INTO customers (company_id, name, email) VALUES ($1,$2,$3) RETURNING id", [co, n, `finance@${n.split(" ")[0].toLowerCase()}.example`], c)).id);

    // [code, name, client, hourly rate, budget, started days ago, ended days ago (null = ongoing), status]
    const plans: [string, string, number, number, number, number, number | null, "active" | "completed" | "planning"][] = [
      ["WAY-BI", "Wayne BI dashboards", 2, 210, 160_000, 205, 75, "completed"], ["UMB-ERP", "Umbrella ERP migration", 1, 225, 300_000, 180, null, "active"],
      ["GLX-DATA", "Globex data platform", 0, 240, 260_000, 120, null, "active"], ["MD-AUDIT", "Massive Dynamic process audit", 3, 200, 40_000, 20, null, "planning"],
    ];
    const titles = ["Discovery workshops", "Current-state assessment", "Solution design", "Build: data model", "Build: integrations", "Testing & UAT", "Go-live", "Hypercare"];
    const running: { id: number; code: string; start: number; end: number; tasks: { id: number }[]; doneUpTo: number; status: string }[] = [];
    for (const [code, name, ci, rate, budget, start, end, status] of plans) {
      const p = await createProject(c, manager, { code, name, customerId: clients[ci], billableRate: rate, startDate: daysAgo(start), endDate: daysAgo(end ?? start - 240), status: "active",
        budgets: { labor: budget * 0.85, expenses: budget * 0.15 } });
      const span = (end ?? start - 240) - start;
      const tasks: { id: number }[] = [];
      for (const [i, title] of titles.entries()) {
        const t = await createTask(c, manager, p.id, { title, assigneeId: emps[i % 5], estimateHours: 40 + Math.round(rand() * 80), priority: i > 5 ? "high" : "medium", dueDate: daysAgo(start + Math.round((span * (i + 1)) / titles.length)) });
        if (i > 0) await addDependency(c, manager, t.id, tasks[i - 1].id);
        tasks.push(t);
      }
      if (status === "planning") { await q("UPDATE projects SET status = 'planning' WHERE id = $1", [p.id], c); continue; }
      // tasks finish in order as the project progresses
      const progress = end != null ? 1 : start / (start + 240);
      const doneUpTo = Math.min(tasks.length, Math.floor(progress * tasks.length));
      for (let i = 0; i < doneUpTo; i++) await updateTask(c, manager, tasks[i].id, { status: "done" });
      if (doneUpTo < tasks.length) await updateTask(c, manager, tasks[doneUpTo].id, { status: "in_progress" });
      running.push({ id: p.id, code, start, end: end ?? 1, tasks, doneUpTo, status });
    }
    // each consultant books a normal working day to one of the projects running that day
    const consultants = emps.slice(0, 5);
    for (const d of workdays(daysAgo(Math.max(...running.map((r) => r.start))), daysAgo(1))) {
      const age = Math.round((today.getTime() - new Date(`${d}T00:00:00Z`).getTime()) / 86400e3);
      const active = running.filter((r) => age <= r.start && age >= r.end);
      if (!active.length) continue;
      for (const [k, e] of consultants.entries()) {
        if (rand() < 0.12) continue; // internal work, training, holidays
        const r = active[k % active.length];
        const ti = Math.max(0, Math.min(Math.floor(((r.start - age) / Math.max(1, r.start - r.end)) * Math.max(1, r.doneUpTo + (r.end > 1 ? 0 : 1))), r.tasks.length - 1));
        await logTime(c, clerk, { projectId: r.id, taskId: r.tasks[ti].id, employeeId: e, workDate: d, hours: 5 + Math.round(rand() * 3), billable: rand() < 0.93 });
      }
    }
    for (const r of running) {
      // bill each completed month; customers pay most of it
      for (let back = 7; back >= 1; back--) {
        const end = iso(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back + 1, 0)));
        if (!(await one("SELECT 1 FROM time_entries WHERE project_id = $1 AND billable AND invoice_id IS NULL AND work_date <= $2", [r.id, end], c))) continue;
        const inv = await billProject(c, manager, r.id, { upTo: end, issueDate: end, dueDays: 30 });
        if (back >= 2 || rand() < 0.4) await recordPayment(c, clerk, inv.id, inv.total, iso(new Date(Math.min(new Date(end).getTime() + 25 * 86400e3, today.getTime()))));
      }
      if (r.status === "completed") await q("UPDATE projects SET status = 'completed' WHERE id = $1", [r.id], c);
      const travel = await submitExpense(c, clerk, { accountCode: "6200", description: `${r.code} client travel`, amount: 900 + Math.round(rand() * 1400), projectId: r.id, incurredOn: daysAgo(Math.max(2, r.start - 20)) });
      await approveAll(c, co, "expense", travel.id, [manager]);
    }
    for (let back = 7; back >= 0; back--) {
      await postEntry(c, co, { memo: "Office rent", date: iso(day(back, 1)), by: manager.email, lines: [{ account: "6100", debit: 6_800 }, { account: A.cash, credit: 6_800 }] });
      await payroll(c, co, back, manager, admin);
    }
    await seedHrActivity(c, co, emps, clerk, manager);
  }

  async function payroll(c: pg.PoolClient, co: number, back: number, manager: Actor, admin: Actor) {
    const period = iso(monthStart(back)).slice(0, 7);
    if (!(await one("SELECT 1 FROM employees WHERE company_id = $1 AND hired_on <= ($2 || '-28')::date", [co, period], c))) return;
    const run = await createPayrollRun(c, manager, period);
    if (back === 0) return; // the current month stays a draft
    await postPayrollRun(c, admin, run.id, iso(day(back, 28)));
    await postEntry(c, co, { memo: `Payroll tax remittance ${period}`, date: iso(day(back - 1, 15)), by: manager.email, lines: [{ account: A.payrollTax, debit: run.tax }, { account: A.cash, credit: run.tax }] });
  }

  async function seedPeople(c: pg.PoolClient, co: number, staff: [string, string, string, number, number][]) {
    const depts: Record<string, number> = {};
    for (const d of new Set(staff.map((s) => s[2]))) depts[d] = (await one("INSERT INTO departments (company_id, name) VALUES ($1,$2) RETURNING id", [co, d], c)).id;
    const ids: number[] = [];
    for (const [name, title, dept, salary, monthsAgo] of staff)
      ids.push((await one("INSERT INTO employees (company_id, name, email, title, department_id, annual_salary, hired_on) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [co, name, `${name.split(" ")[0].toLowerCase()}.${name.split(" ")[1].toLowerCase()}@northwind.example`, title, depts[dept], salary, iso(monthStart(monthsAgo))], c)).id);
    return ids;
  }

  /** Six weeks of attendance plus leave requests (past ones decided, future ones partly pending). */
  async function seedHrActivity(c: pg.PoolClient, co: number, emps: number[], clerk: Actor, manager: Who) {
    for (const d of workdays(daysAgo(42), daysAgo(1)))
      for (const e of emps) {
        const r = rand();
        const status = r < 0.03 ? "absent" : r < 0.25 ? "remote" : "present";
        const inH = 8 + Math.floor(rand() * 2), inM = Math.floor(rand() * 4) * 15;
        const hhmm = (h: number) => `${String(h).padStart(2, "0")}:${String(inM).padStart(2, "0")}`;
        await recordAttendance(c, clerk, { employeeId: e, workDate: d, status, ...(status === "absent" ? {} : { checkIn: hhmm(inH), checkOut: hhmm(inH + 8 + (rand() < 0.3 ? 1 : 0)) }) });
      }
    const kinds = ["vacation", "vacation", "sick", "other"] as const;
    for (const e of emps.filter(() => rand() < 0.7)) {
      const startOffset = Math.round(rand() * 120 - 60);
      const lr = await requestLeave(c, clerk, { employeeId: e, kind: pick(kinds), startDate: daysAgo(-startOffset), endDate: daysAgo(-startOffset - Math.floor(rand() * 6)) });
      if (lr.status === "pending" && (startOffset < 0 || rand() < 0.4)) await approveAll(c, co, "leave_request", lr.id, [manager], rand() < 0.12);
    }
  }

  async function seedCrm(c: pg.PoolClient, co: number, customers: number[], products: { id: number }[], wh: number, clerk: Actor, manager: Actor) {
    const leads: [string, string, string, number][] = [
      ["Dana Whitfield", "Bureau Analytics", "referral", 48_000], ["Felix Moreau", "Lone Pine Media", "event", 12_000], ["Laura Kensington", "Pawnee Parks Dept", "website", 30_000],
      ["Rory Swan", "Very Good Building Co", "outbound", 22_000], ["Marcus Scott", "Dunmore Paper", "partner", 65_000], ["Jamie Hart", "Athlead", "website", 9_000],
      ["Anna Perkins", "Eastside Health", "referral", 41_000], ["Gavin Bell", "Nucleus Inc", "event", 120_000], ["Eric Bachmann", "Aviato", "website", 5_000],
      ["Monica Hale", "Raviga Capital", "referral", 38_000], ["Jared Dunne", "Hollis XYZ", "outbound", 17_000], ["Selena Myers", "Myers Fund", "partner", 54_000],
      ["Kendra Roth", "Waystar Studios", "event", 88_000], ["Sian Royce", "Pierce Media", "outbound", 46_000], ["Tomas Wamberg", "ATN News", "website", 26_000],
      ["Ted Larson", "Richmond AFC", "referral", 33_000], ["Rebecca Walton", "Walton Holdings", "partner", 71_000], ["Leslie Higgs", "Riverside Supporters", "website", 8_000],
    ];
    const statuses = ["new", "new", "contacted", "contacted", "qualified", "disqualified"] as const;
    const oppCustomers = [...customers];
    for (const [i, [name, org, source, value]] of leads.entries()) {
      const l = await one("INSERT INTO leads (company_id, name, organization, email, source, estimated_value, owner_id, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now() - make_interval(days => $8)) RETURNING id",
        [co, name, org, `${name.split(" ")[0].toLowerCase()}@${org.split(" ")[0].toLowerCase()}.example`, source, value, pick([clerk.userId, manager.userId]), 3 + i * 4], c);
      if (i < 7) { const r = await convertLead(c, clerk, l.id, { opportunityName: `${org} workplace refresh` }); oppCustomers.push(r.customerId); }
      else await q("UPDATE leads SET status = $2 WHERE id = $1", [l.id, pick(statuses)], c);
      await q("INSERT INTO sales_activities (company_id, kind, subject, lead_id, owner_id, done_at, created_at) VALUES ($1,'call',$2,$3,$4, now() - make_interval(days => $5), now() - make_interval(days => $5))", [co, `Intro call with ${name}`, l.id, clerk.userId, 2 + i * 3], c);
    }
    // opportunities on existing customers across the pipeline
    const stages = ["prospecting", "qualification", "proposal", "negotiation", "won", "lost"] as const;
    for (let i = 0; i < 16; i++) {
      const stage = stages[i % 6];
      const o = await one("INSERT INTO opportunities (company_id, customer_id, name, amount, stage, probability, expected_close, owner_id) VALUES ($1,$2,$3,$4,'prospecting',0.1,$5,$6) RETURNING id",
        [co, pick(customers), pick(["Laptop fleet refresh", "New office fit-out", "Monitor upgrade", "Hybrid work kits", "Peripherals contract", "Desk & chair rollout"]), 8_000 + Math.round(rand() * 90) * 1000, daysAgo(-10 - Math.round(rand() * 80)), pick([clerk.userId, manager.userId])], c);
      if (stage !== "prospecting") await moveOpportunity(c, clerk, o.id, stage, stage === "lost" ? { lostReason: pick(["Price", "Went with incumbent", "Budget frozen"]) } : {});
      await q("INSERT INTO sales_activities (company_id, kind, subject, opportunity_id, customer_id, owner_id, due_at) SELECT $1, $2, $3, $4, customer_id, $5, now() + make_interval(days => $6) FROM opportunities WHERE id = $4",
        [co, pick(["call", "meeting", "email", "task"]), pick(["Follow up on pricing", "Demo for IT team", "Send revised proposal", "Check budget approval"]), o.id, clerk.userId, Math.round(rand() * 20 - 5)], c);
    }
    // quotations: sent, accepted (stock reserved), converted to invoices, rejected, draft
    for (const [i, action] of (["send", "send", "accept", "accept", "convert", "convert", "reject", null] as const).entries()) {
      const lines = [{ productId: products[i % products.length].id, quantity: 5 + Math.floor(rand() * 10) }, { productId: products[(i + 3) % products.length].id, quantity: 3 + Math.floor(rand() * 8) }];
      const qt = await createQuotation(c, clerk, { customerId: oppCustomers[(i * 3) % oppCustomers.length], warehouseId: wh, validDays: 30, lines });
      if (!action) continue;
      if (action === "send" || action === "reject") await transitionQuotation(c, clerk, qt.id, "send");
      if (action === "accept" || action === "convert") await transitionQuotation(c, clerk, qt.id, "accept");
      if (action === "convert") await transitionQuotation(c, clerk, qt.id, "convert");
      if (action === "reject") await transitionQuotation(c, clerk, qt.id, "reject");
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await migrate();
  console.log((await seed()) ? "demo data loaded" : "database already has users; nothing loaded");
  await pool.end();
}
