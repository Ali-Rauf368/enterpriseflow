import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, q, tx } from "../db/pool.js";
import { requireRole } from "../lib/auth.js";
import { audit } from "../lib/audit.js";
import { conflict, notFound } from "../lib/http.js";
import { approvePurchaseOrder, cancelPurchaseOrder, createPurchaseOrder, receivePurchaseOrder, transferStock } from "../services/inventory.js";
import { lowStock } from "../services/bi.js";

const id = z.object({ id: z.coerce.number().int().positive() });

export default async function inventoryRoutes(app: FastifyInstance) {
  const read = { preHandler: requireRole("viewer") }, staff = { preHandler: requireRole("staff") }, manager = { preHandler: requireRole("manager") };

  app.get("/api/inventory/products", read, async () => ({ products: await q(`
    SELECT p.*, COALESCE(SUM(s.quantity),0) AS on_hand, COALESCE(SUM(s.quantity),0) * p.unit_cost AS stock_value,
           COALESCE(json_object_agg(w.code, s.quantity) FILTER (WHERE w.id IS NOT NULL), '{}') AS by_warehouse
      FROM products p LEFT JOIN stock_levels s ON s.product_id = p.id LEFT JOIN warehouses w ON w.id = s.warehouse_id
     GROUP BY p.id ORDER BY p.sku`) }));
  app.post("/api/inventory/products", manager, async (req, reply) => {
    const b = z.object({ sku: z.string().min(1).max(40).toUpperCase(), name: z.string().min(1).max(200), unitCost: z.number().min(0), unitPrice: z.number().min(0), reorderLevel: z.number().min(0).default(0) }).parse(req.body);
    if (await one("SELECT 1 FROM products WHERE sku = $1", [b.sku])) throw conflict(`SKU ${b.sku} already exists`);
    const p = await one("INSERT INTO products (sku, name, unit_cost, unit_price, reorder_level) VALUES ($1,$2,$3,$4,$5) RETURNING *", [b.sku, b.name, b.unitCost, b.unitPrice, b.reorderLevel]);
    await audit(req.user!.email, "product.create", b.sku, {}, req.ip);
    return reply.code(201).send(p);
  });
  app.get("/api/inventory/low-stock", read, async () => ({ products: await lowStock() }));
  app.get("/api/inventory/warehouses", read, async () => ({ warehouses: await q(`
    SELECT w.*, COALESCE(SUM(s.quantity * p.unit_cost),0) AS stock_value, COALESCE(SUM(s.quantity),0) AS units
      FROM warehouses w LEFT JOIN stock_levels s ON s.warehouse_id = w.id LEFT JOIN products p ON p.id = s.product_id GROUP BY w.id ORDER BY w.code`) }));
  app.get("/api/inventory/movements", read, async () => ({ movements: await q(`
    SELECT m.*, p.sku, p.name AS product, w.code AS warehouse FROM stock_movements m JOIN products p ON p.id = m.product_id JOIN warehouses w ON w.id = m.warehouse_id
     ORDER BY m.created_at DESC, m.id DESC LIMIT 200`) }));
  app.post("/api/inventory/transfers", staff, async (req, reply) => {
    const b = z.object({ productId: z.number().int().positive(), fromWarehouseId: z.number().int().positive(), toWarehouseId: z.number().int().positive(), quantity: z.number().positive() }).parse(req.body);
    await tx((c) => transferStock(c, b.productId, b.fromWarehouseId, b.toWarehouseId, b.quantity));
    await audit(req.user!.email, "stock.transfer", `product:${b.productId}`, b, req.ip);
    return reply.code(201).send({ ok: true });
  });

  app.get("/api/inventory/suppliers", read, async () => ({ suppliers: await q(`
    SELECT s.*, COUNT(po.id)::int AS orders, COALESCE(SUM(po.total) FILTER (WHERE po.status = 'received'),0) AS purchased
      FROM suppliers s LEFT JOIN purchase_orders po ON po.supplier_id = s.id GROUP BY s.id ORDER BY s.name`) }));
  app.post("/api/inventory/suppliers", staff, async (req, reply) => {
    const b = z.object({ name: z.string().min(1).max(200), email: z.string().email().optional() }).parse(req.body);
    return reply.code(201).send(await one("INSERT INTO suppliers (name, email) VALUES ($1,$2) RETURNING *", [b.name, b.email ?? null]));
  });

  app.get("/api/inventory/purchase-orders", read, async () => ({ orders: await q(`
    SELECT po.*, s.name AS supplier, w.code AS warehouse FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id
     ORDER BY po.id DESC LIMIT 300`) }));
  app.get("/api/inventory/purchase-orders/:id", read, async (req) => {
    const { id: poId } = id.parse(req.params);
    const po = await one("SELECT po.*, s.name AS supplier, w.name AS warehouse FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id WHERE po.id = $1", [poId]);
    if (!po) throw notFound("Purchase order not found");
    return { ...po, lines: await q("SELECT l.*, p.sku, p.name FROM purchase_order_lines l JOIN products p ON p.id = l.product_id WHERE po_id = $1 ORDER BY l.id", [poId]) };
  });
  app.post("/api/inventory/purchase-orders", staff, async (req, reply) => {
    const b = z.object({ supplierId: z.number().int().positive(), warehouseId: z.number().int().positive(),
      lines: z.array(z.object({ productId: z.number().int().positive(), quantity: z.number().positive(), unitCost: z.number().min(0).optional() })).min(1).max(100) }).parse(req.body);
    const po = await tx((c) => createPurchaseOrder(c, b, req.user!.email));
    await audit(req.user!.email, "po.create", po.number, { total: po.total }, req.ip);
    return reply.code(201).send(po);
  });
  for (const [action, role, fn] of [["approve", "manager", approvePurchaseOrder], ["receive", "staff", receivePurchaseOrder], ["cancel", "manager", cancelPurchaseOrder]] as const) {
    app.post(`/api/inventory/purchase-orders/:id/${action}`, { preHandler: requireRole(role) }, async (req) => {
      const { id: poId } = id.parse(req.params);
      await tx((c) => fn(c, poId, req.user!.email));
      await audit(req.user!.email, `po.${action}`, `po:${poId}`, {}, req.ip);
      return { ok: true };
    });
  }
}
