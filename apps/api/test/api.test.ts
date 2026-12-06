import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool.js";
import { migrate } from "../src/db/migrate.js";
import { seed, DEMO_PASSWORD, OTHER_TENANT_ADMIN } from "../src/db/seed.js";
import { buildApp } from "../src/app.js";
import { enqueue, runDueJobs } from "../src/lib/jobs.js";

let app: Awaited<ReturnType<typeof buildApp>>;
type H = { authorization: string };
const auth: Record<string, H> = {};
let trading: number, services: number, cust: number;

async function login(email: string, companyId?: number): Promise<H> {
  const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email, password: DEMO_PASSWORD, companyId } });
  expect(r.statusCode, r.body).toBe(200);
  return { authorization: `Bearer ${r.json().token}` };
}

beforeAll(async () => {
  await migrate();
  const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('permissions')")).rows.map((r) => r.tablename);
  await pool.query(`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`);
  await migrate(); // restores built-in roles
  await seed({ force: true });
  app = await buildApp();
  await app.ready();
  ({ id: trading } = (await pool.query("SELECT id FROM companies WHERE name = 'Northwind Trading'")).rows[0]);
  ({ id: services } = (await pool.query("SELECT id FROM companies WHERE name = 'Northwind Services'")).rows[0]);
  ({ id: cust } = (await pool.query("SELECT id FROM customers WHERE company_id = $1 ORDER BY id LIMIT 1", [trading])).rows[0]);
  for (const role of ["admin", "manager", "staff", "viewer", "accountant"]) auth[role] = await login(`${role}@enterpriseflow.dev`, trading);
  auth.contoso = await login(OTHER_TENANT_ADMIN);
});
afterAll(async () => { await app.close(); await pool.end(); });

const get = (url: string, role = "viewer") => app.inject({ method: "GET", url, headers: auth[role] });
const post = (url: string, payload: unknown = {}, role = "staff") => app.inject({ method: "POST", url, payload: payload as object, headers: auth[role] });
const patch = (url: string, payload: unknown, role = "manager") => app.inject({ method: "PATCH", url, payload: payload as object, headers: auth[role] });
const ok = async (p: Promise<{ statusCode: number; body: string; json: () => any }>, status = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(status); return r.json(); }; // eslint-disable-line @typescript-eslint/no-explicit-any
const balanceOf = async (code: string, role = "viewer") => (await ok(get("/api/finance/accounts", role))).accounts.find((a: { code: string }) => a.code === code).balance as number;
const product = async (sku: string) => (await ok(get("/api/inventory/products"))).products.find((p: { sku: string }) => p.sku === sku);
const pendingApproval = async (entityType: string, entityId: number) =>
  (await pool.query("SELECT id FROM workflow_instances WHERE entity_type = $1 AND entity_id = $2 AND status = 'pending'", [entityType, entityId])).rows[0]?.id as number | undefined;

describe("identity: sessions, companies, permissions", () => {
  it("rejects bad credentials and anonymous requests", async () => {
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@enterpriseflow.dev", password: "nope" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/bi/overview" })).statusCode).toBe(401);
  });
  it("me returns the company, role, permissions and every membership", async () => {
    const me = await ok(get("/api/auth/me", "staff"));
    expect(me.user.companyId).toBe(trading);
    expect(me.user.role).toBe("staff");
    expect(me.user.permissions).toContain("finance.write");
    expect(me.user.permissions).not.toContain("approvals.decide");
    expect(me.companies.map((c: { name: string }) => c.name).sort()).toEqual(["Northwind Services", "Northwind Trading"]);
  });
  it("logout revokes the session server-side", async () => {
    const h = await login("viewer@enterpriseflow.dev");
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: h })).statusCode).toBe(200);
    await app.inject({ method: "POST", url: "/api/auth/logout", headers: h });
    expect((await app.inject({ method: "GET", url: "/api/auth/me", headers: h })).statusCode).toBe(401);
  });
  it("switching company changes what the session sees", async () => {
    const h = await login("viewer@enterpriseflow.dev", trading);
    const before = (await ok(app.inject({ method: "GET", url: "/api/projects", headers: h }))).projects.map((p: { code: string }) => p.code);
    expect(before).toEqual(["WMS"]);
    await ok(app.inject({ method: "POST", url: "/api/auth/switch-company", payload: { companyId: services }, headers: h }));
    const after = (await ok(app.inject({ method: "GET", url: "/api/projects", headers: h }))).projects.map((p: { code: string }) => p.code);
    expect(after).toContain("GLX-DATA");
    expect(after).not.toContain("WMS");
  });
  it("permissions gate writes, salaries and payroll", async () => {
    expect((await post("/api/crm/customers", { name: "X" }, "viewer")).statusCode).toBe(403);
    expect((await ok(get("/api/hr/employees", "staff"))).employees[0].annual_salary).toBeUndefined();
    expect((await ok(get("/api/hr/employees", "manager"))).employees[0].annual_salary).toBeGreaterThan(0);
    expect((await get("/api/hr/payroll", "staff")).statusCode).toBe(403);
    // the tenant's custom Accountant role: finance yes, HR no
    expect((await get("/api/finance/journal", "accountant")).statusCode).toBe(200);
    expect((await get("/api/hr/employees", "accountant")).statusCode).toBe(403);
  });
  it("admins create custom roles from the catalog; only real permissions are accepted", async () => {
    expect((await post("/api/admin/roles", { key: "bad", name: "Bad", permissions: ["finance.everything"] }, "admin")).statusCode).toBe(400);
    const role = await ok(post("/api/admin/roles", { key: "sales_rep", name: "Sales rep", permissions: ["crm.read", "crm.write"] }, "admin"), 201);
    expect(role.key).toBe("sales_rep");
    const m = await ok(post("/api/admin/members", { email: "rep@enterpriseflow.dev", name: "Rita Rep", role: "sales_rep" }, "admin"), 201);
    expect(m.tempPassword).toBeTruthy();
    const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "rep@enterpriseflow.dev", password: m.tempPassword } });
    const h = { authorization: `Bearer ${r.json().token}` };
    expect((await app.inject({ method: "GET", url: "/api/crm/leads", headers: h })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/finance/invoices", headers: h })).statusCode).toBe(403);
  });
});

describe("tenant isolation", () => {
  it("another tenant sees none of Northwind's data and can't reach it by id", async () => {
    expect((await ok(get("/api/crm/customers", "contoso"))).customers.map((c: { name: string }) => c.name)).toEqual(["Contoso private customer"]);
    const inv = (await ok(get("/api/finance/invoices"))).invoices[0];
    expect((await get(`/api/finance/invoices/${inv.id}`, "contoso")).statusCode).toBe(404);
    expect((await post(`/api/finance/invoices/${inv.id}/payments`, { amount: 1 }, "contoso")).statusCode).toBe(404);
    expect((await post("/api/auth/switch-company", { companyId: trading }, "contoso")).statusCode).toBe(403);
  });
  it("a company can't use another company's records, even in the same tenant", async () => {
    const servicesCustomer = (await pool.query("SELECT id FROM customers WHERE company_id = $1 LIMIT 1", [services])).rows[0].id;
    expect((await post("/api/finance/invoices", { customerId: servicesCustomer, lines: [{ description: "x", quantity: 1, unitPrice: 10 }] })).statusCode).toBe(404);
  });
});

describe("finance", () => {
  it("every company's books balance", async () => {
    for (const role of ["viewer", "contoso"]) {
      const r = await ok(get("/api/finance/reports", role));
      expect(r.trialBalance.debits).toBeCloseTo(r.trialBalance.credits, 2);
      expect(r.balanceSheet.totalAssets).toBeCloseTo(r.balanceSheet.totalLiabilities + r.balanceSheet.totalEquity, 2);
    }
  });
  it("invoices add tax, take stock, post revenue, tax and cost; payments clear them", async () => {
    const p = await product("MS-ERG");
    const [ar0, tax0, rev0, svc0] = [await balanceOf("1100"), await balanceOf("2200"), await balanceOf("4000"), await balanceOf("4100")];
    const inv = await ok(post("/api/finance/invoices", { customerId: cust, warehouseId: 1, lines: [{ productId: p.id, quantity: 2 }, { description: "Consulting", quantity: 1, unitPrice: 100, taxRateId: null }] }), 201);
    expect(inv.subtotal).toBeCloseTo(p.unit_price * 2 + 100, 2);
    expect(inv.tax).toBeCloseTo(p.unit_price * 2 * 0.08, 2); // default 8% on the product, none on the untaxed line
    expect(inv.total).toBeCloseTo(inv.subtotal + inv.tax, 2);
    expect((await product("MS-ERG")).on_hand).toBe(p.on_hand - 2);
    expect(await balanceOf("1100")).toBeCloseTo(ar0 + inv.total, 2);
    expect(await balanceOf("2200")).toBeCloseTo(tax0 + inv.tax, 2);
    expect(await balanceOf("4000")).toBeCloseTo(rev0 + p.unit_price * 2, 2);
    expect(await balanceOf("4100")).toBeCloseTo(svc0 + 100, 2);
    expect((await post(`/api/finance/invoices/${inv.id}/payments`, { amount: inv.total + 1 })).statusCode).toBe(409);
    expect((await ok(post(`/api/finance/invoices/${inv.id}/payments`, { amount: inv.total }), 201)).status).toBe("paid");
    expect(await balanceOf("1100")).toBeCloseTo(ar0, 2);
  });
  it("refuses unbalanced journal entries", async () => {
    const r = await post("/api/finance/journal", { memo: "x", lines: [{ account: "6100", debit: 100 }, { account: "1000", credit: 90 }] }, "manager");
    expect(r.statusCode).toBe(400);
    expect(r.json().message).toMatch(/does not balance/);
  });
  it("small expenses book at once; larger ones wait for the approval workflow", async () => {
    const supplies0 = await balanceOf("6500");
    const small = await ok(post("/api/finance/expenses", { accountCode: "6500", description: "Pens", amount: 40 }), 201);
    expect(small.status).toBe("approved");
    expect(await balanceOf("6500")).toBeCloseTo(supplies0 + 40, 2);
    const big = await ok(post("/api/finance/expenses", { accountCode: "6200", description: "Conference trip", amount: 1800 }), 201);
    expect(big.status).toBe("pending_approval");
    const travel0 = await balanceOf("6200");
    const inst = (await pendingApproval("expense", big.id))!;
    // in Northwind Trading the expense step belongs to the Accountant role, not managers
    expect((await post(`/api/approvals/${inst}/decision`, { approve: true }, "manager")).statusCode).toBe(403);
    await ok(post(`/api/approvals/${inst}/decision`, { approve: true }, "accountant"));
    expect(await balanceOf("6200")).toBeCloseTo(travel0 + 1800, 2);
  });
});

describe("approval workflows", () => {
  it("purchase orders: requester can't approve; large orders need manager then admin, by different people", async () => {
    const p = await product("LAP-16");
    const small = await ok(post("/api/inventory/purchase-orders", { supplierId: 1, warehouseId: 1, lines: [{ productId: p.id, quantity: 2 }] }, "manager"), 201);
    expect(small.status).toBe("pending_approval");
    const smallInst = (await pendingApproval("purchase_order", small.id))!;
    expect((await post(`/api/approvals/${smallInst}/decision`, { approve: true }, "manager")).json().message).toMatch(/your own request/);
    expect((await post(`/api/inventory/purchase-orders/${small.id}/receive`)).statusCode).toBe(409);

    const big = await ok(post("/api/inventory/purchase-orders", { supplierId: 1, warehouseId: 1, lines: [{ productId: p.id, quantity: 100 }] }), 201);
    const inst = (await pendingApproval("purchase_order", big.id))!;
    expect((await ok(post(`/api/approvals/${inst}/decision`, { approve: true }, "manager"))).status).toBe("pending");
    expect((await post(`/api/approvals/${inst}/decision`, { approve: true }, "manager")).statusCode).toBe(403); // step 2 needs admin
    const stock0 = (await product("LAP-16")).on_hand;
    expect((await ok(post(`/api/approvals/${inst}/decision`, { approve: true }, "admin"))).status).toBe("approved");
    await ok(post(`/api/inventory/purchase-orders/${big.id}/receive`));
    expect((await product("LAP-16")).on_hand).toBe(stock0 + 100);
  });
  it("rejection closes the document and notifies the requester", async () => {
    const before = (await ok(get("/api/notifications", "staff"))).unread;
    const po = await ok(post("/api/inventory/purchase-orders", { supplierId: 2, warehouseId: 1, lines: [{ productId: 1, quantity: 1 }] }), 201);
    await ok(post(`/api/approvals/${(await pendingApproval("purchase_order", po.id))!}/decision`, { approve: false, comment: "Use stock in EAST" }, "manager"));
    const order = (await ok(get("/api/inventory/purchase-orders"))).orders.find((o: { id: number }) => o.id === po.id);
    expect(order.status).toBe("rejected");
    const after = await ok(get("/api/notifications", "staff"));
    expect(after.unread).toBe(before + 1);
    expect(after.notifications[0].title).toMatch(/rejected/);
  });
  it("the inbox shows only requests the caller may decide", async () => {
    const mine = (await ok(get("/api/approvals?scope=mine", "admin"))).approvals;
    expect(mine.length).toBeGreaterThan(0);
    expect((await ok(get("/api/approvals?scope=mine", "staff"))).approvals).toEqual([]);
  });
  it("approved leave fills the attendance sheet", async () => {
    const lr = await ok(post("/api/hr/leave", { employeeId: 1, kind: "vacation", startDate: "2099-03-02", endDate: "2099-03-06" }), 201);
    expect((await post("/api/hr/leave", { employeeId: 1, kind: "sick", startDate: "2099-03-04", endDate: "2099-03-04" })).statusCode).toBe(409); // overlaps
    await ok(post(`/api/approvals/${(await pendingApproval("leave_request", lr.id))!}/decision`, { approve: true }, "manager"));
    const att = await ok(get("/api/hr/attendance?from=2099-03-01&to=2099-03-08"));
    expect(att.attendance.filter((a: { status: string }) => a.status === "leave")).toHaveLength(5);
  });
});

describe("CRM", () => {
  it("lead → customer + opportunity → quotation reserves stock → invoice consumes it", async () => {
    const lead = await ok(post("/api/crm/leads", { name: "Pat Buyer", organization: "Buyer Inc", estimatedValue: 5000 }), 201);
    const conv = await ok(post(`/api/crm/leads/${lead.id}/convert`, { opportunityName: "Buyer Inc laptops" }), 201);
    expect((await post(`/api/crm/leads/${lead.id}/convert`)).statusCode).toBe(409);

    const p = await product("DESK-SIT");
    const qt = await ok(post("/api/crm/quotations", { customerId: conv.customerId, opportunityId: conv.opportunityId, warehouseId: 1, lines: [{ productId: p.id, quantity: 3 }] }), 201);
    await ok(post(`/api/crm/quotations/${qt.id}/accept`));
    const reserved = await product("DESK-SIT");
    expect(reserved.reserved).toBe(p.reserved + 3);
    expect(reserved.available).toBe(p.available - 3);
    // reserved stock can't be sold to someone else
    expect((await post("/api/finance/invoices", { customerId: cust, warehouseId: 1, lines: [{ productId: p.id, quantity: reserved.by_warehouse.MAIN - (reserved.reserved_by_warehouse.MAIN ?? 0) + 1 }] })).statusCode).toBe(409);

    const done = await ok(post(`/api/crm/quotations/${qt.id}/convert`));
    expect(done.invoice.total).toBeCloseTo(qt.total, 2);
    const after = await product("DESK-SIT");
    expect(after.reserved).toBe(p.reserved);
    expect(after.on_hand).toBe(p.on_hand - 3);
    const opp = (await ok(get("/api/crm/opportunities"))).opportunities.find((o: { id: number }) => o.id === conv.opportunityId);
    expect(opp.stage).toBe("won");
  });
  it("a lost deal needs a reason; closed deals don't move", async () => {
    const o = await ok(post("/api/crm/opportunities", { customerId: cust, name: "Chairs", amount: 1000 }), 201);
    expect((await post(`/api/crm/opportunities/${o.id}/stage`, { stage: "lost" })).statusCode).toBe(400);
    await ok(post(`/api/crm/opportunities/${o.id}/stage`, { stage: "lost", lostReason: "Price" }));
    expect((await post(`/api/crm/opportunities/${o.id}/stage`, { stage: "proposal" })).statusCode).toBe(409);
  });
});

describe("projects", () => {
  it("tasks respect dependencies and refuse cycles", async () => {
    const proj = await ok(post("/api/projects", { code: "TST", name: "Test project", customerId: cust, billableRate: 100, status: "active", budgets: { labor: 1000 } }, "manager"), 201);
    const a = await ok(post(`/api/projects/${proj.id}/tasks`, { title: "A" }), 201);
    const b = await ok(post(`/api/projects/${proj.id}/tasks`, { title: "B", dependsOn: [a.id] }), 201);
    expect((await post(`/api/projects/tasks/${a.id}/dependencies`, { dependsOn: b.id })).statusCode).toBe(409);
    expect((await patch(`/api/projects/tasks/${b.id}`, { status: "in_progress" }, "staff")).json().message).toMatch(/Blocked by/);
    await ok(patch(`/api/projects/tasks/${a.id}`, { status: "done" }, "staff"));
    await ok(patch(`/api/projects/tasks/${b.id}`, { status: "in_progress" }, "staff"));
  });
  it("logged billable time is invoiced once at the project rate", async () => {
    const proj = (await ok(get("/api/projects"))).projects.find((p: { code: string }) => p.code === "TST");
    await ok(post(`/api/projects/${proj.id}/time`, { employeeId: 1, workDate: "2026-01-05", hours: 6 }), 201);
    await ok(post(`/api/projects/${proj.id}/time`, { employeeId: 1, workDate: "2026-01-06", hours: 2, billable: false }), 201);
    expect((await post(`/api/projects/${proj.id}/time`, { employeeId: 1, workDate: "2026-01-05", hours: 20 })).statusCode).toBe(400); // > 24 h that day
    const inv = await ok(post(`/api/projects/${proj.id}/bill`, {}, "manager"), 201);
    expect(inv.subtotal).toBe(600);
    expect((await post(`/api/projects/${proj.id}/bill`, {}, "manager")).statusCode).toBe(409);
    const detail = await ok(get(`/api/projects/${proj.id}`, "manager"));
    expect(detail.hours).toBe(8);
    expect(detail.billed).toBe(600);
  });
});

describe("HR & payroll", () => {
  it("drafts a run, posts it with payroll.post only, books salaries", async () => {
    const run = await ok(post("/api/hr/payroll", { period: "2099-01" }, "manager"), 201);
    expect(run.net).toBeCloseTo(run.gross - run.tax, 2);
    const sal0 = await balanceOf("6000");
    expect((await post(`/api/hr/payroll/${run.id}/post`, {}, "manager")).statusCode).toBe(403);
    await ok(post(`/api/hr/payroll/${run.id}/post`, {}, "admin"));
    expect(await balanceOf("6000")).toBeCloseTo(sal0 + run.gross, 2);
  });
  it("attendance computes hours from check-in and check-out", async () => {
    const a = await ok(post("/api/hr/attendance", { employeeId: 2, workDate: "2099-04-01", status: "present", checkIn: "08:30", checkOut: "17:15" }), 201);
    expect(a.hours).toBe(8.75);
    expect((await post("/api/hr/attendance", { employeeId: 2, workDate: "2099-04-02", status: "present", checkIn: "17:00", checkOut: "08:00" })).statusCode).toBe(400);
  });
});

describe("background jobs", () => {
  it("overdue reminders notify finance once a week per invoice", async () => {
    const before = (await ok(get("/api/notifications", "staff"))).unread;
    await enqueue("invoices.overdue_reminders");
    await runDueJobs();
    const after = await ok(get("/api/notifications", "staff"));
    expect(after.unread).toBe(before + 1);
    expect(after.notifications[0].kind).toBe("invoice.overdue");
    await enqueue("invoices.overdue_reminders");
    await runDueJobs();
    expect((await ok(get("/api/notifications", "staff"))).unread).toBe(before + 1);
  });
  it("expired quotations release their reservations", async () => {
    const p = await product("CAM-HD");
    const qt = await ok(post("/api/crm/quotations", { customerId: cust, warehouseId: 1, validDays: 5, lines: [{ productId: p.id, quantity: 4 }] }), 201);
    await ok(post(`/api/crm/quotations/${qt.id}/accept`));
    expect((await product("CAM-HD")).reserved).toBe(p.reserved + 4);
    await pool.query("UPDATE quotations SET valid_until = CURRENT_DATE - 1 WHERE id = $1", [qt.id]);
    await enqueue("quotations.expire");
    await runDueJobs();
    expect((await product("CAM-HD")).reserved).toBe(p.reserved);
  });
  it("failing jobs retry, then fail", async () => {
    const { registerJob } = await import("../src/lib/jobs.js");
    registerJob("test.boom", async () => { throw new Error("boom"); });
    const job = (await enqueue("test.boom", {}, { maxAttempts: 2 }))!;
    await runDueJobs();
    let row = (await pool.query("SELECT * FROM background_jobs WHERE id = $1", [job.id])).rows[0];
    expect([row.status, row.attempts, row.last_error]).toEqual(["queued", 1, "boom"]);
    await pool.query("UPDATE background_jobs SET run_at = now() WHERE id = $1", [job.id]);
    await runDueJobs();
    row = (await pool.query("SELECT * FROM background_jobs WHERE id = $1", [job.id])).rows[0];
    expect([row.status, row.attempts]).toEqual(["failed", 2]);
  });
});

describe("BI", () => {
  it("overview is per company and consistent with the ledger", async () => {
    const r = await ok(get("/api/bi/overview"));
    expect(r.pnl).toHaveLength(12);
    expect(r.kpis.headcount).toBe(15);
    expect(r.kpis.cash).toBeCloseTo(await balanceOf("1000"), 2);
    expect(r.aging.reduce((s: number, b: { amount: number }) => s + b.amount, 0)).toBeCloseTo(r.kpis.receivablesOpen, 2);
    expect(r.kpis.pipelineValue).toBeGreaterThan(0);
    expect((await ok(get("/api/bi/overview", "contoso"))).kpis.headcount).toBe(0);
  });
});
