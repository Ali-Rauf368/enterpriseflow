import type pg from "pg";
import { one, q } from "../db/pool.js";
import { badRequest, conflict, forbidden, notFound, money } from "../lib/http.js";
import { ACCOUNTS as A, postEntry } from "./ledger.js";

/** Removes stock; refuses to go below zero. */
export async function takeStock(c: pg.PoolClient, productId: number, warehouseId: number, quantity: number, reason: string, reference = "", date?: string) {
  const row = await one("UPDATE stock_levels SET quantity = quantity - $3 WHERE product_id = $1 AND warehouse_id = $2 AND quantity >= $3 RETURNING quantity", [productId, warehouseId, quantity], c);
  if (!row) {
    const p = await one("SELECT sku FROM products WHERE id = $1", [productId], c);
    throw conflict(`Not enough stock of ${p?.sku ?? productId} in that warehouse`);
  }
  await q("INSERT INTO stock_movements (product_id, warehouse_id, quantity, reason, reference, created_at) VALUES ($1,$2,$3,$4,$5,COALESCE($6::timestamptz, now()))", [productId, warehouseId, -quantity, reason, reference, date ?? null], c);
}

export async function addStock(c: pg.PoolClient, productId: number, warehouseId: number, quantity: number, reason: string, reference = "", date?: string) {
  await q(`INSERT INTO stock_levels (product_id, warehouse_id, quantity) VALUES ($1,$2,$3)
           ON CONFLICT (product_id, warehouse_id) DO UPDATE SET quantity = stock_levels.quantity + EXCLUDED.quantity`, [productId, warehouseId, quantity], c);
  await q("INSERT INTO stock_movements (product_id, warehouse_id, quantity, reason, reference, created_at) VALUES ($1,$2,$3,$4,$5,COALESCE($6::timestamptz, now()))", [productId, warehouseId, quantity, reason, reference, date ?? null], c);
}

/** Moves stock between warehouses; value doesn't change, so nothing is posted to the ledger. */
export async function transferStock(c: pg.PoolClient, productId: number, from: number, to: number, quantity: number) {
  if (from === to) throw badRequest("Pick two different warehouses");
  await takeStock(c, productId, from, quantity, "transfer", `to warehouse ${to}`);
  await addStock(c, productId, to, quantity, "transfer", `from warehouse ${from}`);
}

export async function createPurchaseOrder(c: pg.PoolClient, po: { supplierId: number; warehouseId: number; lines: { productId: number; quantity: number; unitCost?: number }[] }, by: string) {
  if (!(await one("SELECT 1 FROM suppliers WHERE id = $1", [po.supplierId], c))) throw notFound("Supplier not found");
  if (!(await one("SELECT 1 FROM warehouses WHERE id = $1", [po.warehouseId], c))) throw notFound("Warehouse not found");
  const lines = [];
  for (const l of po.lines) {
    const p = await one("SELECT id, unit_cost FROM products WHERE id = $1", [l.productId], c);
    if (!p) throw notFound(`Product ${l.productId} not found`);
    lines.push({ productId: p.id, quantity: l.quantity, unitCost: l.unitCost ?? p.unit_cost });
  }
  const total = money(lines.reduce((s, l) => s + l.quantity * l.unitCost, 0));
  const { id } = (await one("SELECT nextval(pg_get_serial_sequence('purchase_orders','id')) AS id", [], c))!;
  const number = `PO-${String(id).padStart(5, "0")}`;
  await q("INSERT INTO purchase_orders (id, number, supplier_id, warehouse_id, total, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [id, number, po.supplierId, po.warehouseId, total, by], c);
  for (const l of lines) await q("INSERT INTO purchase_order_lines (po_id, product_id, quantity, unit_cost) VALUES ($1,$2,$3,$4)", [id, l.productId, l.quantity, l.unitCost], c);
  return { id, number, total };
}

/** Approval needs a second person: whoever raised the order can't approve it. */
export async function approvePurchaseOrder(c: pg.PoolClient, id: number, by: string) {
  const po = await one("SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE", [id], c);
  if (!po) throw notFound("Purchase order not found");
  if (po.status !== "draft") throw conflict(`Purchase order is ${po.status}`);
  if (po.created_by === by) throw forbidden("A purchase order must be approved by someone other than its creator");
  await q("UPDATE purchase_orders SET status = 'approved', approved_by = $2 WHERE id = $1", [id, by], c);
}

/** Receiving puts the goods in stock and books the supplier bill: Dr Inventory / Cr Payable. */
export async function receivePurchaseOrder(c: pg.PoolClient, id: number, by: string, date?: string) {
  const po = await one("SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE", [id], c);
  if (!po) throw notFound("Purchase order not found");
  if (po.status !== "approved") throw conflict(po.status === "draft" ? "Purchase order must be approved before receiving" : `Purchase order is ${po.status}`);
  for (const l of await q("SELECT * FROM purchase_order_lines WHERE po_id = $1", [id], c)) await addStock(c, l.product_id, po.warehouse_id, l.quantity, "receipt", po.number, date);
  await q("UPDATE purchase_orders SET status = 'received', received_at = COALESCE($2::timestamptz, now()) WHERE id = $1", [id, date ?? null], c);
  await postEntry(c, { memo: `Goods received ${po.number}`, source: "receipt", sourceId: id, date, by, lines: [{ account: A.inventory, debit: po.total }, { account: A.payable, credit: po.total }] });
}

export async function cancelPurchaseOrder(c: pg.PoolClient, id: number) {
  const po = await one("UPDATE purchase_orders SET status = 'cancelled' WHERE id = $1 AND status IN ('draft','approved') RETURNING id", [id], c);
  if (!po) throw conflict("Only draft or approved purchase orders can be cancelled");
}
