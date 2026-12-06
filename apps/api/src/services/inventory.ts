import type pg from "pg";
import { one, q } from "../db/pool.js";
import { badRequest, conflict, owned, money } from "../lib/http.js";
import type { Actor } from "../lib/auth.js";
import { cancelApproval, registerApprovalHandler, startApproval } from "../lib/workflows.js";
import { ACCOUNTS as A, postEntry } from "./ledger.js";
import { nextNumber } from "./numbering.js";

/** On hand, reserved and available for one product in one warehouse; locks the stock row. */
async function stockFor(c: pg.PoolClient, companyId: number, productId: number, warehouseId: number) {
  const level = await one("SELECT quantity FROM stock_levels WHERE company_id = $1 AND product_id = $2 AND warehouse_id = $3 FOR UPDATE", [companyId, productId, warehouseId], c);
  const res = await one("SELECT COALESCE(SUM(quantity),0) AS reserved FROM stock_reservations WHERE company_id = $1 AND product_id = $2 AND warehouse_id = $3 AND status = 'active'", [companyId, productId, warehouseId], c);
  const onHand = Number(level?.quantity ?? 0), reserved = Number(res!.reserved);
  return { onHand, reserved, available: onHand - reserved };
}

async function shortage(c: pg.PoolClient, productId: number, s: { onHand: number; reserved: number; available: number }, want: number) {
  const p = await one("SELECT sku FROM products WHERE id = $1", [productId], c);
  return conflict(`Not enough ${p?.sku ?? productId}: ${Math.max(0, s.available)} available${s.reserved ? ` (${s.reserved} of ${s.onHand} reserved for quotations)` : ""}, ${want} needed`);
}

/** Removes stock. Stock reserved for quotations isn't available. */
export async function takeStock(c: pg.PoolClient, companyId: number, productId: number, warehouseId: number, quantity: number, reason: string, reference = "", date?: string) {
  const s = await stockFor(c, companyId, productId, warehouseId);
  if (s.available < quantity) throw await shortage(c, productId, s, quantity);
  await q("UPDATE stock_levels SET quantity = quantity - $4 WHERE company_id = $1 AND product_id = $2 AND warehouse_id = $3", [companyId, productId, warehouseId, quantity], c);
  await q("INSERT INTO stock_movements (company_id, product_id, warehouse_id, quantity, reason, reference, created_at) VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()))", [companyId, productId, warehouseId, -quantity, reason, reference, date ?? null], c);
}

export async function addStock(c: pg.PoolClient, companyId: number, productId: number, warehouseId: number, quantity: number, reason: string, reference = "", date?: string) {
  await q(`INSERT INTO stock_levels (company_id, product_id, warehouse_id, quantity) VALUES ($1,$2,$3,$4)
           ON CONFLICT (product_id, warehouse_id) DO UPDATE SET quantity = stock_levels.quantity + EXCLUDED.quantity`, [companyId, productId, warehouseId, quantity], c);
  await q("INSERT INTO stock_movements (company_id, product_id, warehouse_id, quantity, reason, reference, created_at) VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()))", [companyId, productId, warehouseId, quantity, reason, reference, date ?? null], c);
}

/** Holds stock for a quotation until it expires, is converted, or is released. */
export async function reserveStock(c: pg.PoolClient, companyId: number, quotationId: number, productId: number, warehouseId: number, quantity: number, expiresAt: string) {
  const s = await stockFor(c, companyId, productId, warehouseId);
  if (s.available < quantity) throw await shortage(c, productId, s, quantity);
  await q("INSERT INTO stock_reservations (company_id, product_id, warehouse_id, quotation_id, quantity, expires_at) VALUES ($1,$2,$3,$4,$5,$6)", [companyId, productId, warehouseId, quotationId, quantity, expiresAt], c);
}
export const releaseReservations = (c: pg.PoolClient, companyId: number, quotationId: number) =>
  q("UPDATE stock_reservations SET status = 'released' WHERE company_id = $1 AND quotation_id = $2 AND status = 'active'", [companyId, quotationId], c);

/** Moves stock between warehouses; value doesn't change, so nothing is posted to the ledger. */
export async function transferStock(c: pg.PoolClient, companyId: number, productId: number, from: number, to: number, quantity: number) {
  if (from === to) throw badRequest("Pick two different warehouses");
  await owned(c, "products", companyId, productId, "Product");
  await owned(c, "warehouses", companyId, from, "Warehouse");
  await owned(c, "warehouses", companyId, to, "Warehouse");
  await takeStock(c, companyId, productId, from, quantity, "transfer", `to warehouse ${to}`);
  await addStock(c, companyId, productId, to, quantity, "transfer", `from warehouse ${from}`);
}

/** Raises a purchase order and starts its approval workflow. */
export async function createPurchaseOrder(c: pg.PoolClient, actor: Actor, po: { supplierId: number; warehouseId: number; lines: { productId: number; quantity: number; unitCost?: number }[] }) {
  await owned(c, "suppliers", actor.companyId, po.supplierId, "Supplier");
  await owned(c, "warehouses", actor.companyId, po.warehouseId, "Warehouse");
  const lines = [];
  for (const l of po.lines) {
    const p = await owned(c, "products", actor.companyId, l.productId, `Product ${l.productId}`);
    lines.push({ productId: p.id, quantity: l.quantity, unitCost: l.unitCost ?? p.unit_cost });
  }
  const total = money(lines.reduce((s, l) => s + l.quantity * l.unitCost, 0));
  const number = await nextNumber(c, "purchase_orders", actor.companyId, "PO");
  const row = await one("INSERT INTO purchase_orders (company_id, number, supplier_id, warehouse_id, total, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [actor.companyId, number, po.supplierId, po.warehouseId, total, actor.email], c);
  for (const l of lines) await q("INSERT INTO purchase_order_lines (company_id, po_id, product_id, quantity, unit_cost) VALUES ($1,$2,$3,$4,$5)", [actor.companyId, row.id, l.productId, l.quantity, l.unitCost], c);
  const approval = await startApproval(c, actor, { entityType: "purchase_order", entityId: row.id, amount: total, title: `${number} (${total.toFixed(2)})` });
  return { id: row.id as number, number, total, status: approval.status === "approved" ? "approved" : "pending_approval" };
}

registerApprovalHandler("purchase_order", {
  link: () => "/inventory/purchasing",
  onApproved: async (c, actor, id) => { await q("UPDATE purchase_orders SET status = 'approved' WHERE company_id = $1 AND id = $2 AND status = 'pending_approval'", [actor.companyId, id], c); },
  onRejected: async (c, actor, id) => { await q("UPDATE purchase_orders SET status = 'rejected' WHERE company_id = $1 AND id = $2 AND status = 'pending_approval'", [actor.companyId, id], c); },
});

/** Receiving puts the goods in stock and books the supplier bill: Dr Inventory / Cr Payable. */
export async function receivePurchaseOrder(c: pg.PoolClient, actor: Actor, id: number, date?: string) {
  const po = await owned(c, "purchase_orders", actor.companyId, id, "Purchase order", true);
  if (po.status !== "approved") throw conflict(po.status === "pending_approval" ? "Purchase order must be approved before receiving" : `Purchase order is ${po.status}`);
  for (const l of await q("SELECT * FROM purchase_order_lines WHERE company_id = $1 AND po_id = $2", [actor.companyId, id], c)) await addStock(c, actor.companyId, l.product_id, po.warehouse_id, l.quantity, "receipt", po.number, date);
  await q("UPDATE purchase_orders SET status = 'received', received_at = COALESCE($3::timestamptz, now()) WHERE company_id = $1 AND id = $2", [actor.companyId, id, date ?? null], c);
  await postEntry(c, actor.companyId, { memo: `Goods received ${po.number}`, source: "receipt", sourceId: id, date, by: actor.email, lines: [{ account: A.inventory, debit: po.total }, { account: A.payable, credit: po.total }] });
}

export async function cancelPurchaseOrder(c: pg.PoolClient, actor: Actor, id: number) {
  const po = await one("UPDATE purchase_orders SET status = 'cancelled' WHERE company_id = $1 AND id = $2 AND status IN ('pending_approval','approved') RETURNING id", [actor.companyId, id], c);
  if (!po) throw conflict("Only purchase orders awaiting approval or approved can be cancelled");
  await cancelApproval(c, actor.companyId, "purchase_order", id);
}
