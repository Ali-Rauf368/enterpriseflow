import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool.js";
import { migrate } from "../src/db/migrate.js";
import { seed, DEMO_PASSWORD } from "../src/db/seed.js";
import { buildApp } from "../src/app.js";

let app: Awaited<ReturnType<typeof buildApp>>;
const auth: Record<string, { authorization: string }> = {};

beforeAll(async () => {
  await migrate();
  const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).rows.map((r) => r.tablename);
  await pool.query(`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`);
  await seed({ force: true });
  app = await buildApp();
  await app.ready();
  for (const role of ["admin", "manager", "staff", "viewer"]) {
    const r = await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: `${role}@enterpriseflow.dev`, password: DEMO_PASSWORD } });
    auth[role] = { authorization: `Bearer ${r.json().token}` };
  }
});
afterAll(async () => { await app.close(); await pool.end(); });

const get = (url: string, role = "viewer") => app.inject({ method: "GET", url, headers: auth[role] });
const post = (url: string, payload: unknown, role = "staff") => app.inject({ method: "POST", url, payload: payload as object, headers: auth[role] });
const balanceOf = async (code: string) => (await get("/api/finance/accounts")).json().accounts.find((a: { code: string }) => a.code === code).balance as number;
const onHand = async (productId: number, warehouse = "MAIN") => Number((await get("/api/inventory/products")).json().products.find((p: { id: number }) => p.id === productId).by_warehouse[warehouse] ?? 0);

describe("auth & roles", () => {
  it("rejects bad credentials and anonymous requests", async () => {
    expect((await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@enterpriseflow.dev", password: "nope" } })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/bi/overview" })).statusCode).toBe(401);
  });
  it("viewers can read but not write", async () => {
    expect((await get("/api/finance/invoices")).statusCode).toBe(200);
    expect((await post("/api/finance/customers", { name: "X" }, "viewer")).statusCode).toBe(403);
  });
  it("hides salaries from non-managers and payroll entirely", async () => {
    const staffView = (await get("/api/hr/employees", "staff")).json().employees[0];
    expect(staffView.annual_salary).toBeUndefined();
    expect((await get("/api/hr/employees", "manager")).json().employees[0].annual_salary).toBeGreaterThan(0);
    expect((await get("/api/hr/payroll", "staff")).statusCode).toBe(403);
  });
});

describe("ledger", () => {
  it("demo books balance and the balance sheet adds up", async () => {
    const r = (await get("/api/finance/reports")).json();
    expect(r.trialBalance.debits).toBeCloseTo(r.trialBalance.credits, 2);
    expect(r.balanceSheet.totalAssets).toBeCloseTo(r.balanceSheet.totalLiabilities + r.balanceSheet.totalEquity, 2);
  });
  it("refuses unbalanced or unknown-account entries", async () => {
    const unbalanced = await post("/api/finance/journal", { memo: "x", lines: [{ account: "6100", debit: 100 }, { account: "1000", credit: 90 }] }, "manager");
    expect(unbalanced.statusCode).toBe(400);
    expect(unbalanced.json().message).toMatch(/does not balance/);
    expect((await post("/api/finance/journal", { memo: "x", lines: [{ account: "9999", debit: 1 }, { account: "1000", credit: 1 }] }, "manager")).statusCode).toBe(400);
    expect((await post("/api/finance/journal", { memo: "x", lines: [{ account: "6100", debit: 1 }, { account: "1000", credit: 1 }] }, "staff")).statusCode).toBe(403);
  });
});

describe("sales", () => {
  it("invoicing takes stock and posts revenue and cost; payment clears the receivable", async () => {
    const product = (await get("/api/inventory/products")).json().products.find((p: { sku: string }) => p.sku === "MS-ERG");
    const [stock0, ar0, rev0, inv0] = [await onHand(product.id), await balanceOf("1100"), await balanceOf("4000"), await balanceOf("1200")];
    const r = await post("/api/finance/invoices", { customerId: 1, warehouseId: 1, lines: [{ productId: product.id, quantity: 2 }, { description: "Consulting", quantity: 1, unitPrice: 100 }] });
    expect(r.statusCode).toBe(201);
    const { id, total } = r.json();
    expect(total).toBeCloseTo(product.unit_price * 2 + 100, 2);
    expect(await onHand(product.id)).toBe(stock0 - 2);
    expect(await balanceOf("1100")).toBeCloseTo(ar0 + total, 2);
    expect(await balanceOf("4000")).toBeCloseTo(rev0 + total, 2);
    expect(await balanceOf("1200")).toBeCloseTo(inv0 - product.unit_cost * 2, 2);

    expect((await post(`/api/finance/invoices/${id}/payments`, { amount: total + 1 })).statusCode).toBe(409);
    expect((await post(`/api/finance/invoices/${id}/payments`, { amount: 50 })).json().status).toBe("partial");
    expect((await post(`/api/finance/invoices/${id}/payments`, { amount: total - 50 })).json().status).toBe("paid");
    expect(await balanceOf("1100")).toBeCloseTo(ar0, 2);
  });
  it("a stock shortage rejects the whole invoice", async () => {
    const product = (await get("/api/inventory/products")).json().products[0];
    const count = (await get("/api/finance/invoices")).json().invoices.length;
    const r = await post("/api/finance/invoices", { customerId: 1, warehouseId: 1, lines: [{ productId: product.id, quantity: 1_000_000 }] });
    expect(r.statusCode).toBe(409);
    expect((await get("/api/finance/invoices")).json().invoices.length).toBe(count);
  });
});

describe("procurement", () => {
  it("needs a second person to approve, and receiving adds stock and a payable", async () => {
    const product = (await get("/api/inventory/products")).json().products[0];
    const [stock0, ap0] = [await onHand(product.id), await balanceOf("2000")];
    const { id, total } = (await post("/api/inventory/purchase-orders", { supplierId: 1, warehouseId: 1, lines: [{ productId: product.id, quantity: 10, unitCost: 5 }] }, "manager")).json();
    expect(total).toBe(50);
    expect((await post(`/api/inventory/purchase-orders/${id}/receive`, {})).statusCode).toBe(409); // not approved yet
    expect((await post(`/api/inventory/purchase-orders/${id}/approve`, {}, "manager")).statusCode).toBe(403); // own order
    expect((await post(`/api/inventory/purchase-orders/${id}/approve`, {}, "admin")).statusCode).toBe(200);
    expect((await post(`/api/inventory/purchase-orders/${id}/receive`, {})).statusCode).toBe(200);
    expect(await onHand(product.id)).toBe(stock0 + 10);
    expect(await balanceOf("2000")).toBeCloseTo(ap0 + 50, 2);
    expect((await post(`/api/inventory/purchase-orders/${id}/receive`, {})).statusCode).toBe(409);
  });
  it("transfers move stock between warehouses", async () => {
    const product = (await get("/api/inventory/products")).json().products[0];
    const [main0, east0] = [await onHand(product.id, "MAIN"), await onHand(product.id, "EAST")];
    expect((await post("/api/inventory/transfers", { productId: product.id, fromWarehouseId: 1, toWarehouseId: 2, quantity: 3 })).statusCode).toBe(201);
    expect(await onHand(product.id, "MAIN")).toBe(main0 - 3);
    expect(await onHand(product.id, "EAST")).toBe(east0 + 3);
  });
});

describe("HR & payroll", () => {
  it("drafts a run, only admins post it, and posting books salaries", async () => {
    expect((await post("/api/hr/payroll", { period: "2099-13" }, "manager")).statusCode).toBe(400);
    const run = (await post("/api/hr/payroll", { period: "2099-01" }, "manager")).json();
    expect(run.employees).toBeGreaterThan(0);
    expect(run.net).toBeCloseTo(run.gross - run.tax, 2);
    expect((await post("/api/hr/payroll", { period: "2099-01" }, "manager")).statusCode).toBe(409);
    const sal0 = await balanceOf("6000");
    expect((await post(`/api/hr/payroll/${run.id}/post`, {}, "manager")).statusCode).toBe(403);
    expect((await post(`/api/hr/payroll/${run.id}/post`, {}, "admin")).statusCode).toBe(200);
    expect(await balanceOf("6000")).toBeCloseTo(sal0 + run.gross, 2);
    expect((await post(`/api/hr/payroll/${run.id}/post`, {}, "admin")).statusCode).toBe(409);
  });
  it("leave requests are decided once", async () => {
    const lr = (await post("/api/hr/leave", { employeeId: 1, kind: "vacation", startDate: "2099-02-01", endDate: "2099-02-05" })).json();
    expect((await post("/api/hr/leave", { employeeId: 1, kind: "vacation", startDate: "2099-02-05", endDate: "2099-02-01" })).statusCode).toBe(400);
    expect((await post(`/api/hr/leave/${lr.id}/decision`, { approve: true }, "manager")).json().status).toBe("approved");
    expect((await post(`/api/hr/leave/${lr.id}/decision`, { approve: false }, "manager")).statusCode).toBe(409);
  });
});

describe("BI", () => {
  it("overview returns 12 months and consistent KPIs", async () => {
    const res = await get("/api/bi/overview");
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json();
    expect(r.pnl).toHaveLength(12);
    expect(r.kpis.headcount).toBe(15);
    expect(r.kpis.ytdRevenue).toBeGreaterThan(0);
    expect(r.aging.reduce((s: number, b: { amount: number }) => s + b.amount, 0)).toBeCloseTo(r.kpis.receivablesOpen, 2);
    expect(r.kpis.cash).toBeCloseTo(await balanceOf("1000"), 2);
  });
});
