import type pg from "pg";
import { one, q } from "../db/pool.js";
import { badRequest, conflict, money, owned } from "../lib/http.js";
import type { Actor } from "../lib/auth.js";
import { audit } from "../lib/audit.js";
import { registerApprovalHandler, startApproval } from "../lib/workflows.js";
import { ACCOUNTS as A, EXPENSE_ACCOUNTS, postEntry } from "./ledger.js";
import { takeStock } from "./inventory.js";
import { nextNumber } from "./numbering.js";

export interface ItemInput { productId?: number; description?: string; quantity: number; unitPrice?: number; taxRateId?: number | null }
export interface Item { productId: number | null; description: string; quantity: number; unitPrice: number; unitCost: number; taxRateId: number | null; taxRate: number }

/**
 * Resolves document lines: product defaults (name, price), and tax. An omitted taxRateId
 * means the company's default rate; null means no tax.
 */
export async function resolveItems(c: pg.PoolClient, companyId: number, input: ItemInput[]) {
  const def = await one("SELECT id, rate FROM tax_rates WHERE company_id = $1 AND is_default AND active", [companyId], c);
  const items: Item[] = [];
  for (const l of input) {
    let tax: { id: number; rate: number } | null = def;
    if (l.taxRateId === null) tax = null;
    else if (l.taxRateId !== undefined) {
      tax = await owned(c, "tax_rates", companyId, l.taxRateId, "Tax rate");
      if (!(tax as unknown as { active: boolean }).active) throw badRequest("That tax rate is no longer active");
    }
    if (l.productId) {
      const p = await owned(c, "products", companyId, l.productId, `Product ${l.productId}`);
      items.push({ productId: p.id, description: l.description ?? p.name, quantity: l.quantity, unitPrice: l.unitPrice ?? p.unit_price, unitCost: p.unit_cost, taxRateId: tax?.id ?? null, taxRate: tax?.rate ?? 0 });
    } else {
      if (!l.description || l.unitPrice == null) throw badRequest("A line without a product needs a description and unitPrice");
      items.push({ productId: null, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, unitCost: 0, taxRateId: tax?.id ?? null, taxRate: tax?.rate ?? 0 });
    }
  }
  const lineNet = (i: Item) => money(i.quantity * i.unitPrice);
  const subtotal = money(items.reduce((s, i) => s + lineNet(i), 0));
  const tax = money(items.reduce((s, i) => s + money(lineNet(i) * i.taxRate), 0));
  return { items, subtotal, tax, total: money(subtotal + tax) };
}


export interface InvoiceInput {
  customerId: number; dueDays?: number; issueDate?: string; projectId?: number;
  /** Required when any line sells a product: stock is taken from here. */
  warehouseId?: number;
  lines: ItemInput[];
}

/**
 * Issues an invoice. Dr Receivable (total) / Cr Product Sales & Service Revenue (net) / Cr Sales Tax (tax).
 * Product lines also take stock and move its cost: Dr COGS / Cr Inventory. Stock already promised to
 * other quotations can't be sold; `quotationId` lets a converted quotation use its own reservation.
 */
export async function createInvoice(c: pg.PoolClient, actor: Actor, inv: InvoiceInput, opts: { quotationId?: number } = {}) {
  await owned(c, "customers", actor.companyId, inv.customerId, "Customer");
  if (inv.projectId) await owned(c, "projects", actor.companyId, inv.projectId, "Project");
  const { items, subtotal, tax, total } = await resolveItems(c, actor.companyId, inv.lines);
  if (total <= 0) throw badRequest("Invoice total must be positive");
  if (items.some((i) => i.productId)) {
    if (!inv.warehouseId) throw badRequest("warehouseId is required to sell products");
    await owned(c, "warehouses", actor.companyId, inv.warehouseId, "Warehouse");
  }
  const number = await nextNumber(c, "invoices", actor.companyId, "INV");
  const row = await one(`INSERT INTO invoices (company_id, number, customer_id, project_id, issue_date, due_date, subtotal, tax, total)
           VALUES ($1,$2,$3,$4,COALESCE($5::date,CURRENT_DATE),COALESCE($5::date,CURRENT_DATE) + $6::int,$7,$8,$9) RETURNING id`,
    [actor.companyId, number, inv.customerId, inv.projectId ?? null, inv.issueDate ?? null, inv.dueDays ?? 30, subtotal, tax, total], c);
  const id = row.id as number;
  if (opts.quotationId) await q("UPDATE stock_reservations SET status = 'consumed' WHERE company_id = $1 AND quotation_id = $2 AND status = 'active'", [actor.companyId, opts.quotationId], c);
  let cost = 0, goods = 0;
  for (const i of items) {
    await q("INSERT INTO invoice_items (company_id, invoice_id, product_id, description, quantity, unit_price, tax_rate_id, tax_rate) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [actor.companyId, id, i.productId, i.description, i.quantity, i.unitPrice, i.taxRateId, i.taxRate], c);
    if (i.productId) {
      await takeStock(c, actor.companyId, i.productId, inv.warehouseId!, i.quantity, "sale", number, inv.issueDate);
      cost += i.unitCost * i.quantity; goods += i.quantity * i.unitPrice;
    }
  }
  await postEntry(c, actor.companyId, { memo: `Invoice ${number}`, source: "invoice", sourceId: id, date: inv.issueDate, by: actor.email, lines: [
    { account: A.receivable, debit: total }, { account: A.revenue, credit: money(goods) }, { account: A.serviceRevenue, credit: money(subtotal - money(goods)) }, { account: A.salesTax, credit: tax },
    { account: A.cogs, debit: money(cost) }, { account: A.inventory, credit: money(cost) },
  ] });
  return { id, number, subtotal, tax, total };
}

/** Records a customer payment: Dr Cash / Cr Receivable. Overpayment is refused. */
export async function recordPayment(c: pg.PoolClient, actor: Actor, invoiceId: number, amount: number, date?: string, method = "bank_transfer") {
  const inv = await owned(c, "invoices", actor.companyId, invoiceId, "Invoice", true);
  if (inv.status === "void") throw conflict("Invoice is void");
  const open = money(inv.total - inv.paid);
  amount = money(amount);
  if (amount > open) throw conflict(`Payment ${amount.toFixed(2)} exceeds the open balance ${open.toFixed(2)}`);
  const paid = money(inv.paid + amount);
  const status = paid >= inv.total ? "paid" : "partial";
  await q("UPDATE invoices SET paid = $3, status = $4 WHERE company_id = $1 AND id = $2", [actor.companyId, invoiceId, paid, status], c);
  const pay = await one("INSERT INTO payments (company_id, invoice_id, amount, paid_on, method) VALUES ($1,$2,$3,COALESCE($4::date,CURRENT_DATE),$5) RETURNING id", [actor.companyId, invoiceId, amount, date ?? null, method], c);
  await postEntry(c, actor.companyId, { memo: `Payment for ${inv.number}`, source: "payment", sourceId: pay.id, date, by: actor.email, lines: [{ account: A.cash, debit: amount }, { account: A.receivable, credit: amount }] });
  return { id: pay.id as number, paid, status };
}

export interface ExpenseInput { accountCode: string; description: string; amount: number; incurredOn?: string; supplierId?: number; projectId?: number }

/** Submits an expense for approval. Once approved it is booked: Dr expense account / Cr Cash. */
export async function submitExpense(c: pg.PoolClient, actor: Actor, e: ExpenseInput) {
  if (!EXPENSE_ACCOUNTS.includes(e.accountCode)) throw badRequest(`Expenses can be booked to ${EXPENSE_ACCOUNTS.join(", ")}`);
  if (e.supplierId) await owned(c, "suppliers", actor.companyId, e.supplierId, "Supplier");
  if (e.projectId) await owned(c, "projects", actor.companyId, e.projectId, "Project");
  const row = await one(`INSERT INTO expenses (company_id, account_code, supplier_id, project_id, description, amount, incurred_on, submitted_by)
                         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::date,CURRENT_DATE),$8) RETURNING id`,
    [actor.companyId, e.accountCode, e.supplierId ?? null, e.projectId ?? null, e.description, money(e.amount), e.incurredOn ?? null, actor.email], c);
  const approval = await startApproval(c, actor, { entityType: "expense", entityId: row.id, amount: e.amount, title: `Expense: ${e.description} (${money(e.amount).toFixed(2)})` });
  return { id: row.id as number, status: approval.status === "approved" ? "approved" : "pending_approval" };
}

registerApprovalHandler("expense", {
  link: () => "/finance/expenses",
  async onApproved(c, actor, id) {
    const e = await one("UPDATE expenses SET status = 'approved' WHERE company_id = $1 AND id = $2 RETURNING *", [actor.companyId, id], c);
    await postEntry(c, actor.companyId, { memo: `Expense: ${e.description}`, source: "expense", sourceId: id, date: e.incurred_on, by: actor.email, lines: [{ account: e.account_code, debit: e.amount }, { account: A.cash, credit: e.amount }] });
    await audit(actor.companyId, actor.email, "expense.approved", `expense:${id}`, {}, undefined, c);
  },
  async onRejected(c, actor, id) {
    await q("UPDATE expenses SET status = 'rejected' WHERE company_id = $1 AND id = $2", [actor.companyId, id], c);
  },
});
