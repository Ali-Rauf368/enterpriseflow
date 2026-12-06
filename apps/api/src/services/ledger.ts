import { q, one, type Db } from "../db/pool.js";
import { badRequest, money } from "../lib/http.js";

/** Account codes other modules post to. Every company gets the same starting chart. */
export const ACCOUNTS = {
  cash: "1000", receivable: "1100", inventory: "1200",
  payable: "2000", payrollTax: "2100", salesTax: "2200",
  equity: "3000",
  revenue: "4000", serviceRevenue: "4100",
  cogs: "5000", salaries: "6000", operating: "6100",
} as const;

export const DEFAULT_ACCOUNTS: [string, string, string][] = [
  ["1000", "Cash", "asset"], ["1100", "Accounts Receivable", "asset"], ["1200", "Inventory", "asset"],
  ["2000", "Accounts Payable", "liability"], ["2100", "Payroll Taxes Payable", "liability"], ["2200", "Sales Tax Payable", "liability"],
  ["3000", "Owner's Equity", "equity"],
  ["4000", "Product Sales", "revenue"], ["4100", "Service Revenue", "revenue"],
  ["5000", "Cost of Goods Sold", "expense"], ["6000", "Salaries Expense", "expense"], ["6100", "Rent & Facilities", "expense"],
  ["6200", "Travel", "expense"], ["6300", "Marketing", "expense"], ["6400", "Software & Subscriptions", "expense"], ["6500", "Office Supplies", "expense"],
];
/** Expense accounts people may book expenses to (COGS and salaries are posted by the system). */
export const EXPENSE_ACCOUNTS = ["6100", "6200", "6300", "6400", "6500"];

export interface Line { account: string; debit?: number; credit?: number }

/**
 * Posts a balanced journal entry in one company. Lines name accounts by code; zero lines are dropped.
 * Throws 400 when debits and credits differ or an account code is unknown.
 */
export async function postEntry(db: Db, companyId: number, e: { memo: string; lines: Line[]; source?: string; sourceId?: number; date?: string; by?: string }) {
  const lines = e.lines.map((l) => ({ account: l.account, debit: money(l.debit ?? 0), credit: money(l.credit ?? 0) })).filter((l) => l.debit || l.credit);
  if (lines.length < 2) throw badRequest("A journal entry needs at least two non-zero lines");
  if (lines.some((l) => l.debit < 0 || l.credit < 0 || (l.debit && l.credit))) throw badRequest("Each line is either a positive debit or a positive credit");
  const dr = money(lines.reduce((s, l) => s + l.debit, 0)), cr = money(lines.reduce((s, l) => s + l.credit, 0));
  if (dr !== cr) throw badRequest(`Entry does not balance: debits ${dr.toFixed(2)} ≠ credits ${cr.toFixed(2)}`);

  const codes = [...new Set(lines.map((l) => l.account))];
  const accts = await q<{ id: number; code: string }>("SELECT id, code FROM accounts WHERE company_id = $1 AND code = ANY($2)", [companyId, codes], db);
  const byCode = new Map(accts.map((a) => [a.code, a.id]));
  const missing = codes.filter((c) => !byCode.has(c));
  if (missing.length) throw badRequest(`Unknown account code: ${missing.join(", ")}`);

  const entry = await one<{ id: number }>(
    "INSERT INTO journal_entries (company_id, memo, source, source_id, entry_date, created_by) VALUES ($1,$2,$3,$4,COALESCE($5::date, CURRENT_DATE),$6) RETURNING id",
    [companyId, e.memo, e.source ?? "manual", e.sourceId ?? null, e.date ?? null, e.by ?? "system"], db);
  for (const l of lines) await q("INSERT INTO journal_lines (company_id, entry_id, account_id, debit, credit) VALUES ($1,$2,$3,$4,$5)", [companyId, entry!.id, byCode.get(l.account), l.debit, l.credit], db);
  return entry!.id;
}

/** Balance per account, signed by its normal side (assets/expenses debit-positive, the rest credit-positive). */
export async function balances(companyId: number, { from, to }: { from?: string; to?: string } = {}, db?: Db) {
  return q<{ code: string; name: string; type: string; debit: number; credit: number; balance: number }>(`
    SELECT a.code, a.name, a.type,
           COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit,
           CASE WHEN a.type IN ('asset','expense') THEN COALESCE(SUM(l.debit - l.credit),0) ELSE COALESCE(SUM(l.credit - l.debit),0) END AS balance
      FROM accounts a
      LEFT JOIN (SELECT l.account_id, l.debit, l.credit FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
                  WHERE e.company_id = $1 AND ($2::date IS NULL OR e.entry_date >= $2) AND ($3::date IS NULL OR e.entry_date <= $3)) l ON l.account_id = a.id
     WHERE a.company_id = $1
     GROUP BY a.id ORDER BY a.code`, [companyId, from ?? null, to ?? null], db);
}
