import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcryptjs";
import { one, pool, q, tx } from "./pool.js";
import { migrate } from "./migrate.js";
import { ACCOUNTS as A, DEFAULT_ACCOUNTS, postEntry } from "../services/ledger.js";
import { addStock, approvePurchaseOrder, createPurchaseOrder, receivePurchaseOrder } from "../services/inventory.js";
import { createInvoice, recordPayment } from "../services/finance.js";
import { createPayrollRun, postPayrollRun } from "../services/hr.js";

export const DEMO_PASSWORD = "enterpriseflow-demo";
export const DEMO_USERS = [
  ["admin@enterpriseflow.dev", "Avery Admin", "admin"],
  ["manager@enterpriseflow.dev", "Morgan Manager", "manager"],
  ["staff@enterpriseflow.dev", "Sam Staff", "staff"],
  ["viewer@enterpriseflow.dev", "Vic Viewer", "viewer"],
] as const;

/** Deterministic pseudo-random numbers so every fresh database looks the same. */
function rng(seed = 42) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Loads a year of demo activity into an empty database. Returns false when users already exist.
 * Everything goes through the same services the API uses, so the ledger balances.
 */
export async function seed({ force = false } = {}) {
  if (!force && (await one("SELECT 1 FROM users LIMIT 1"))) return false;
  const rand = rng();
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  for (const [email, name, role] of DEMO_USERS) await q("INSERT INTO users (email, name, role, password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING", [email, name, role, hash]);
  for (const [code, name, type] of DEFAULT_ACCOUNTS) await q("INSERT INTO accounts (code, name, type) VALUES ($1,$2,$3) ON CONFLICT (code) DO NOTHING", [code, name, type]);

  const today = new Date();
  const monthStart = (back: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1));
  const day = (back: number, d: number) => { const x = monthStart(back); x.setUTCDate(d); return x > today ? today : x; };
  const start = monthStart(12);

  await tx(async (c) => {
    await postEntry(c, { memo: "Owner investment", date: iso(start), lines: [{ account: A.cash, debit: 750_000 }, { account: A.equity, credit: 750_000 }] });

    const [main, east] = [
      (await one("INSERT INTO warehouses (code, name) VALUES ('MAIN','Main Distribution Center') RETURNING id", [], c)).id,
      (await one("INSERT INTO warehouses (code, name) VALUES ('EAST','East Coast Depot') RETURNING id", [], c)).id,
    ];
    const products = [];
    for (const [sku, name, cost, price, reorder] of [
      ["LAP-14", "Laptop 14\"", 620, 1049, 60], ["LAP-16", "Laptop 16\" Pro", 980, 1699, 40], ["MON-27", "27\" 4K Monitor", 210, 399, 80],
      ["DOCK-USB", "USB-C Dock", 58, 139, 120], ["KB-MECH", "Mechanical Keyboard", 41, 99, 150], ["MS-ERG", "Ergonomic Mouse", 19, 55, 200],
      ["HDST-BT", "Bluetooth Headset", 64, 149, 100], ["CAM-HD", "HD Webcam", 33, 85, 100], ["CHAIR-ERG", "Ergonomic Chair", 180, 379, 40], ["DESK-SIT", "Sit-Stand Desk", 260, 589, 30],
    ] as const) products.push(await one("INSERT INTO products (sku, name, unit_cost, unit_price, reorder_level) VALUES ($1,$2,$3,$4,$5) RETURNING *", [sku, name, cost, Math.round(price * 1.1) - 1, reorder], c));
    // opening stock, bought before the demo year with the owner's cash
    let opening = 0;
    for (const p of products) { const n = Math.round(p.reorder_level * 2); await addStock(c, p.id, main, n, "adjustment", "opening stock", iso(start)); opening += n * p.unit_cost; }
    await postEntry(c, { memo: "Opening stock", date: iso(start), lines: [{ account: A.inventory, debit: opening }, { account: A.cash, credit: opening }] });

    const suppliers = [];
    for (const n of ["Northwind Components", "Contoso Hardware", "Fabrikam Furniture", "Tailspin Peripherals"]) suppliers.push((await one("INSERT INTO suppliers (name, email) VALUES ($1,$2) RETURNING id", [n, `orders@${n.split(" ")[0].toLowerCase()}.example`], c)).id);
    const customers = [];
    for (const n of ["Acme Corp", "Globex", "Initech", "Umbrella Health", "Stark Logistics", "Wayne Analytics", "Hooli", "Pied Piper", "Vandelay Imports", "Soylent Foods"]) customers.push((await one("INSERT INTO customers (name, email) VALUES ($1,$2) RETURNING id", [n, `ap@${n.split(" ")[0].toLowerCase()}.example`], c)).id);

    const depts: Record<string, number> = {};
    for (const d of ["Engineering", "Sales", "Operations", "Finance", "People"]) depts[d] = (await one("INSERT INTO departments (name) VALUES ($1) RETURNING id", [d], c)).id;
    const staff: [string, string, string, number, number][] = [
      ["Priya Natarajan", "VP Engineering", "Engineering", 185000, 12], ["Diego Alvarez", "Senior Engineer", "Engineering", 142000, 12], ["Hana Kim", "Engineer", "Engineering", 118000, 12],
      ["Tomás Silva", "Engineer", "Engineering", 112000, 7], ["Grace Okafor", "Head of Sales", "Sales", 150000, 12], ["Liam Chen", "Account Executive", "Sales", 95000, 12],
      ["Sofia Rossi", "Account Executive", "Sales", 92000, 9], ["Noah Williams", "Sales Development Rep", "Sales", 68000, 4], ["Amara Mensah", "Operations Lead", "Operations", 105000, 12],
      ["Jonas Becker", "Warehouse Supervisor", "Operations", 72000, 12], ["Mei Tanaka", "Logistics Coordinator", "Operations", 64000, 10], ["Fatima Haddad", "Controller", "Finance", 128000, 12],
      ["Oliver Brown", "Accountant", "Finance", 82000, 12], ["Chloe Martin", "People Partner", "People", 88000, 11], ["Ethan Park", "Recruiter", "People", 74000, 3],
    ];
    const emps = [];
    for (const [name, title, dept, salary, monthsAgo] of staff)
      emps.push((await one("INSERT INTO employees (name, email, title, department_id, annual_salary, hired_on) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [name, `${name.split(" ")[0].toLowerCase()}@enterpriseflow.dev`, title, depts[dept], salary, iso(monthStart(monthsAgo))], c)).id);

    const [admin, manager, clerk] = DEMO_USERS.map((u) => u[0]);
    for (let back = 11; back >= 0; back--) {
      const current = back === 0;
      // restock: each warehouse orders whatever has fallen below twice its reorder level
      for (const wh of [main, east]) {
        if (current && today.getUTCDate() < 3) break;
        const share = wh === main ? 0.75 : 0.25;
        const levels = await q("SELECT p.id, p.reorder_level, COALESCE(s.quantity,0) AS qty FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id AND s.warehouse_id = $1", [wh], c);
        const lines = levels.filter((p) => p.qty < p.reorder_level * 2 * share).map((p) => ({ productId: p.id, quantity: Math.round(p.reorder_level * 3.5 * share - p.qty) }));
        if (!lines.length) continue;
        const po = await createPurchaseOrder(c, { supplierId: pick(suppliers), warehouseId: wh, lines }, clerk);
        await q("UPDATE purchase_orders SET created_at = $2 WHERE id = $1", [po.id, day(back, 1)], c);
        await approvePurchaseOrder(c, po.id, manager);
        await receivePurchaseOrder(c, po.id, clerk, iso(day(back, 3)));
        // suppliers are paid the following month
        if (!current) await postEntry(c, { memo: `Supplier payment ${po.number}`, date: iso(day(back - 1, 10)), by: manager, lines: [{ account: A.payable, debit: po.total }, { account: A.cash, credit: po.total }] });
      }
      // sales grow through the year
      const full = 18 + Math.round((11 - back) * 1.1 + rand() * 5);
      const n = current ? Math.round((full * today.getUTCDate()) / 30) : full;
      for (let i = 0; i < n; i++) {
        const date = day(back, 1 + Math.floor(rand() * (current ? today.getUTCDate() : 28)));
        const stockWh = rand() < 0.75 ? main : east;
        const avail = await q("SELECT p.id, s.quantity FROM products p JOIN stock_levels s ON s.product_id = p.id AND s.warehouse_id = $1 WHERE s.quantity >= 2", [stockWh], c);
        if (!avail.length) continue;
        const chosen = [...new Set(Array.from({ length: 1 + Math.floor(rand() * 3) }, () => pick(avail)))];
        const invLines = chosen.map((p) => ({ productId: p.id, quantity: Math.max(1, Math.min(Math.floor(p.quantity / 3), 3 + Math.floor(rand() * 22))) }));
        if (rand() < 0.3) invLines.push({ description: "Setup & onboarding services", quantity: 1, unitPrice: 500 + Math.round(rand() * 20) * 100 } as never);
        const inv = await createInvoice(c, { customerId: pick(customers), warehouseId: stockWh, issueDate: iso(date), dueDays: pick([15, 30, 30, 45]), lines: invLines }, clerk);
        // most invoices from earlier months are paid; some stay open or partly paid
        const r = rand();
        if (back >= 2 ? r < 0.92 : back === 1 ? r < 0.55 : r < 0.15) await recordPayment(c, inv.id, inv.total, clerk, iso(new Date(Math.min(date.getTime() + (10 + Math.floor(rand() * 30)) * 86400e3, today.getTime()))));
        else if (r < 0.97 && back >= 1) await recordPayment(c, inv.id, Math.round(inv.total * 0.4), clerk, iso(new Date(Math.min(date.getTime() + 20 * 86400e3, today.getTime()))));
      }
      // monthly overheads
      await postEntry(c, { memo: "Office rent", date: iso(day(back, 1)), by: manager, lines: [{ account: A.operating, debit: 14_500 }, { account: A.cash, credit: 14_500 }] });
      const software = 4_200 + Math.round(rand() * 1800);
      await postEntry(c, { memo: "Software & utilities", date: iso(day(back, 5)), by: manager, lines: [{ account: A.operating, debit: software }, { account: A.cash, credit: software }] });
      // payroll: past months are posted; the current month is left as a draft
      const period = iso(monthStart(back)).slice(0, 7);
      const run = await createPayrollRun(c, period, manager);
      if (!current) {
        await postPayrollRun(c, run.id, admin, iso(day(back, 28)));
        await postEntry(c, { memo: `Payroll tax remittance ${period}`, date: iso(day(back - 1, 15)), by: manager, lines: [{ account: A.payrollTax, debit: run.tax }, { account: A.cash, credit: run.tax }] });
      }
    }

    // leave requests
    const kinds = ["vacation", "vacation", "sick", "other"] as const;
    for (let i = 0; i < 14; i++) {
      const s = new Date(today.getTime() + Math.round((rand() * 120 - 80) * 86400e3));
      const e = new Date(s.getTime() + Math.floor(rand() * 7) * 86400e3);
      const status = s > today ? (rand() < 0.6 ? "pending" : "approved") : rand() < 0.85 ? "approved" : "rejected";
      await q("INSERT INTO leave_requests (employee_id, kind, start_date, end_date, reason, status, decided_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [pick(emps), pick(kinds), iso(s), iso(e), "", status, status === "pending" ? null : manager], c);
    }
  });
  return true;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await migrate();
  console.log((await seed()) ? "demo data loaded" : "database already has users; nothing loaded");
  await pool.end();
}
