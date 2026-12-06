import type pg from "pg";
import { one, q } from "../db/pool.js";
import { badRequest, conflict, notFound, money } from "../lib/http.js";
import { ACCOUNTS as A, postEntry } from "./ledger.js";
import { takeStock } from "./inventory.js";

export interface InvoiceInput {
  customerId: number;
  dueDays?: number;
  issueDate?: string;
  /** Required when any line sells a product: stock is taken from here. */
  warehouseId?: number;
  lines: { productId?: number; description?: string; quantity: number; unitPrice?: number }[];
}

/**
 * Issues an invoice: Dr Receivable / Cr Revenue. Product lines also take stock out of the
 * warehouse and move its cost: Dr COGS / Cr Inventory. Fails as a whole if stock is short.
 */
export async function createInvoice(c: pg.PoolClient, inv: InvoiceInput, by: string) {
  if (!(await one("SELECT 1 FROM customers WHERE id = $1", [inv.customerId], c))) throw notFound("Customer not found");
  const lines = [];
  let cost = 0;
  for (const l of inv.lines) {
    if (l.productId) {
      const p = await one("SELECT * FROM products WHERE id = $1", [l.productId], c);
      if (!p) throw notFound(`Product ${l.productId} not found`);
      lines.push({ productId: p.id, description: l.description ?? p.name, quantity: l.quantity, unitPrice: l.unitPrice ?? p.unit_price });
      cost += p.unit_cost * l.quantity;
    } else {
      if (!l.description || l.unitPrice == null) throw badRequest("A line without a product needs a description and unitPrice");
      lines.push({ productId: null, description: l.description, quantity: l.quantity, unitPrice: l.unitPrice });
    }
  }
  if (lines.some((l) => l.productId) && !inv.warehouseId) throw badRequest("warehouseId is required to sell products");
  const total = money(lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0));
  if (total <= 0) throw badRequest("Invoice total must be positive");

  const { id } = (await one("SELECT nextval(pg_get_serial_sequence('invoices','id')) AS id", [], c))!;
  const number = `INV-${String(id).padStart(5, "0")}`;
  await q(`INSERT INTO invoices (id, number, customer_id, issue_date, due_date, total)
           VALUES ($1,$2,$3,COALESCE($4::date,CURRENT_DATE),COALESCE($4::date,CURRENT_DATE) + $5::int,$6)`,
    [id, number, inv.customerId, inv.issueDate ?? null, inv.dueDays ?? 30, total], c);
  for (const l of lines) {
    await q("INSERT INTO invoice_lines (invoice_id, product_id, description, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)", [id, l.productId, l.description, l.quantity, l.unitPrice], c);
    if (l.productId) await takeStock(c, l.productId, inv.warehouseId!, l.quantity, "sale", number, inv.issueDate);
  }
  await postEntry(c, { memo: `Invoice ${number}`, source: "invoice", sourceId: id, date: inv.issueDate, by, lines: [
    { account: A.receivable, debit: total }, { account: A.revenue, credit: total },
    { account: A.cogs, debit: cost }, { account: A.inventory, credit: cost },
  ] });
  return { id, number, total };
}

/** Records a customer payment: Dr Cash / Cr Receivable. Overpayment is refused. */
export async function recordPayment(c: pg.PoolClient, invoiceId: number, amount: number, by: string, date?: string) {
  const inv = await one("SELECT * FROM invoices WHERE id = $1 FOR UPDATE", [invoiceId], c);
  if (!inv) throw notFound("Invoice not found");
  if (inv.status === "void") throw conflict("Invoice is void");
  const open = money(inv.total - inv.paid);
  amount = money(amount);
  if (amount > open) throw conflict(`Payment ${amount.toFixed(2)} exceeds the open balance ${open.toFixed(2)}`);
  const paid = money(inv.paid + amount);
  await q("UPDATE invoices SET paid = $2, status = $3 WHERE id = $1", [invoiceId, paid, paid >= inv.total ? "paid" : "partial"], c);
  const pay = await one("INSERT INTO payments (invoice_id, amount, paid_on) VALUES ($1,$2,COALESCE($3::date,CURRENT_DATE)) RETURNING id", [invoiceId, amount, date ?? null], c);
  await postEntry(c, { memo: `Payment for ${inv.number}`, source: "payment", sourceId: pay.id, date, by, lines: [{ account: A.cash, debit: amount }, { account: A.receivable, credit: amount }] });
  return { id: pay.id, paid, status: paid >= inv.total ? "paid" : "partial" };
}
