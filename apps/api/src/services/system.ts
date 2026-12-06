import type pg from "pg";
import { one, q, tx } from "../db/pool.js";
import { registerJob } from "../lib/jobs.js";
import { notifyUsers } from "../lib/notify.js";
import { createDefaultWorkflows } from "../lib/workflows.js";
import { DEFAULT_ACCOUNTS } from "./ledger.js";

/** Everything a new company needs before its first transaction: chart of accounts, a default tax rate and approval workflows. */
export async function setupCompany(c: pg.PoolClient, companyId: number, taxRate = 0.08) {
  for (const [code, name, type] of DEFAULT_ACCOUNTS) await q("INSERT INTO accounts (company_id, code, name, type) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [companyId, code, name, type], c);
  await q("INSERT INTO tax_rates (company_id, name, rate, is_default) VALUES ($1,'Standard',$2,true), ($1,'Zero-rated',0,false) ON CONFLICT DO NOTHING", [companyId, taxRate], c);
  await createDefaultWorkflows(c, companyId);
}

/** Members whose role grants a permission. */
const membersWith = (c: pg.PoolClient, companyId: number, perm: string) =>
  q<{ user_id: number }>("SELECT m.user_id FROM memberships m JOIN role_permissions rp ON rp.role_id = m.role_id WHERE m.company_id = $1 AND rp.permission_code = $2", [companyId, perm], c);

// Daily: tell finance about invoices that are overdue (at most once a week per invoice).
registerJob("invoices.overdue_reminders", async () => tx(async (c) => {
  const due = await q(`UPDATE invoices i SET reminded_at = now() FROM customers cu
                        WHERE cu.id = i.customer_id AND i.status IN ('issued','partial') AND i.due_date < CURRENT_DATE AND (i.reminded_at IS NULL OR i.reminded_at < now() - interval '7 days')
                        RETURNING i.company_id, i.number, i.total - i.paid AS open, CURRENT_DATE - i.due_date AS days, cu.name AS customer`, [], c);
  const byCompany = new Map<number, typeof due>();
  for (const d of due) byCompany.set(d.company_id, [...(byCompany.get(d.company_id) ?? []), d]);
  for (const [companyId, list] of byCompany) {
    const users = (await membersWith(c, companyId, "finance.write")).map((u) => u.user_id);
    const sum = list.reduce((s, d) => s + Number(d.open), 0);
    await notifyUsers(c, companyId, users, { kind: "invoice.overdue", title: `${list.length} invoice${list.length > 1 ? "s" : ""} overdue (${sum.toFixed(2)} open)`,
      body: list.slice(0, 5).map((d) => `${d.number} · ${d.customer} · ${d.days} days`).join("\n"), link: "/finance?status=overdue" });
  }
  return { invoices: due.length, companies: byCompany.size };
}), { everyMinutes: 24 * 60 });

// Hourly: quotations past their validity expire and their stock reservations are released.
registerJob("quotations.expire", async () => tx(async (c) => {
  const expired = await q("UPDATE quotations SET status = 'expired' WHERE status IN ('draft','sent','accepted') AND valid_until < CURRENT_DATE RETURNING id", [], c);
  const released = await q("UPDATE stock_reservations SET status = 'released' WHERE status = 'active' AND (expires_at < now() OR quotation_id = ANY($1)) RETURNING id", [expired.map((e) => e.id)], c);
  return { quotations: expired.length, reservations: released.length };
}), { everyMinutes: 60 });

// Weekly: read notifications older than 90 days, finished jobs older than 30 days and expired sessions are removed.
registerJob("system.cleanup", async () => {
  const n = await q("DELETE FROM notifications WHERE read_at < now() - interval '90 days' RETURNING id");
  const j = await q("DELETE FROM background_jobs WHERE status IN ('done','failed') AND finished_at < now() - interval '30 days' RETURNING id");
  const s = await q("DELETE FROM sessions WHERE expires_at < now() - interval '7 days' RETURNING id");
  return { notifications: n.length, jobs: j.length, sessions: s.length };
}, { everyMinutes: 7 * 24 * 60 });

export const companyOf = (id: number) => one("SELECT * FROM companies WHERE id = $1", [id]);
