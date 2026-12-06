import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { one, q } from "../db/pool.js";
import { requirePerm } from "../lib/auth.js";
import { conflict, notFound } from "../lib/http.js";
import { change, idOf, positiveId } from "../lib/route.js";
import { cancelPurchaseOrder, createPurchaseOrder, receivePurchaseOrder, transferStock } from "../services/inventory.js";
import { lowStock } from "../services/bi.js";

export default async function inventoryRoutes(app: FastifyInstance) {
  const read = { preHandler: requirePerm("inventory.read") }, write = { preHandler: requirePerm("inventory.write") }, manage = { preHandler: requirePerm("inventory.manage") };

  app.get("/api/inventory/products", read, async (req) => ({ products: await q(`
    SELECT p.*, COALESCE(s.on_hand,0) AS on_hand, COALESCE(r.reserved,0) AS reserved, COALESCE(s.on_hand,0) - COALESCE(r.reserved,0) AS available,
           COALESCE(s.on_hand,0) * p.unit_cost AS stock_value, COALESCE(s.by_warehouse,'{}') AS by_warehouse, COALESCE(r.reserved_by_warehouse,'{}') AS reserved_by_warehouse
      FROM products p
      LEFT JOIN (SELECT sl.product_id, SUM(sl.quantity) AS on_hand, json_object_agg(w.code, sl.quantity) AS by_warehouse FROM stock_levels sl JOIN warehouses w ON w.id = sl.warehouse_id GROUP BY 1) s ON s.product_id = p.id
      LEFT JOIN (SELECT x.product_id, SUM(x.q) AS reserved, json_object_agg(x.code, x.q) AS reserved_by_warehouse FROM
                  (SELECT sr.product_id, w.code, SUM(sr.quantity) AS q FROM stock_reservations sr JOIN warehouses w ON w.id = sr.warehouse_id WHERE sr.status = 'active' GROUP BY 1, 2) x GROUP BY 1) r ON r.product_id = p.id
     WHERE p.company_id = $1 ORDER BY p.sku`, [req.ctx!.companyId]) }));
  app.post("/api/inventory/products", manage, async (req, reply) => {
    const b = z.object({ sku: z.string().min(1).max(40).toUpperCase(), name: z.string().min(1).max(200), unitCost: z.number().min(0), unitPrice: z.number().min(0), reorderLevel: z.number().min(0).default(0) }).parse(req.body);
    return reply.code(201).send(await change(req, "product.create", async (c, a) => {
      if (await one("SELECT 1 FROM products WHERE company_id = $1 AND sku = $2", [a.companyId, b.sku], c)) throw conflict(`SKU ${b.sku} already exists`);
      return one("INSERT INTO products (company_id, sku, name, unit_cost, unit_price, reorder_level) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *", [a.companyId, b.sku, b.name, b.unitCost, b.unitPrice, b.reorderLevel], c);
    }, b.sku));
  });
  app.get("/api/inventory/low-stock", read, async (req) => ({ products: await lowStock(req.ctx!.companyId) }));

  app.get("/api/inventory/warehouses", read, async (req) => ({ warehouses: await q(`
    SELECT w.*, COALESCE(SUM(s.quantity * p.unit_cost),0) AS stock_value, COALESCE(SUM(s.quantity),0) AS units
      FROM warehouses w LEFT JOIN stock_levels s ON s.warehouse_id = w.id LEFT JOIN products p ON p.id = s.product_id WHERE w.company_id = $1 GROUP BY w.id ORDER BY w.code`, [req.ctx!.companyId]) }));
  app.post("/api/inventory/warehouses", manage, async (req, reply) => {
    const b = z.object({ code: z.string().min(1).max(12).toUpperCase(), name: z.string().min(1).max(100) }).parse(req.body);
    return reply.code(201).send(await change(req, "warehouse.create", async (c, a) => {
      if (await one("SELECT 1 FROM warehouses WHERE company_id = $1 AND code = $2", [a.companyId, b.code], c)) throw conflict(`Warehouse ${b.code} exists`);
      return one("INSERT INTO warehouses (company_id, code, name) VALUES ($1,$2,$3) RETURNING *", [a.companyId, b.code, b.name], c);
    }, b.code));
  });
  app.get("/api/inventory/movements", read, async (req) => ({ movements: await q(`
    SELECT m.*, p.sku, p.name AS product, w.code AS warehouse FROM stock_movements m JOIN products p ON p.id = m.product_id JOIN warehouses w ON w.id = m.warehouse_id
     WHERE m.company_id = $1 ORDER BY m.created_at DESC, m.id DESC LIMIT 200`, [req.ctx!.companyId]) }));
  app.get("/api/inventory/reservations", read, async (req) => ({ reservations: await q(`
    SELECT r.*, p.sku, p.name AS product, w.code AS warehouse, qt.number AS quotation, c.name AS customer
      FROM stock_reservations r JOIN products p ON p.id = r.product_id JOIN warehouses w ON w.id = r.warehouse_id JOIN quotations qt ON qt.id = r.quotation_id JOIN customers c ON c.id = qt.customer_id
     WHERE r.company_id = $1 ORDER BY r.status = 'active' DESC, r.expires_at LIMIT 200`, [req.ctx!.companyId]) }));
  app.post("/api/inventory/transfers", write, async (req, reply) => {
    const b = z.object({ productId: positiveId, fromWarehouseId: positiveId, toWarehouseId: positiveId, quantity: z.number().positive() }).parse(req.body);
    await change(req, "stock.transfer", (c, a) => transferStock(c, a.companyId, b.productId, b.fromWarehouseId, b.toWarehouseId, b.quantity), `product:${b.productId}`, b);
    return reply.code(201).send({ ok: true });
  });

  app.get("/api/inventory/suppliers", read, async (req) => ({ suppliers: await q(`
    SELECT s.*, COUNT(po.id)::int AS orders, COALESCE(SUM(po.total) FILTER (WHERE po.status = 'received'),0) AS purchased
      FROM suppliers s LEFT JOIN purchase_orders po ON po.supplier_id = s.id WHERE s.company_id = $1 GROUP BY s.id ORDER BY s.name`, [req.ctx!.companyId]) }));
  app.post("/api/inventory/suppliers", manage, async (req, reply) => {
    const b = z.object({ name: z.string().min(1).max(200), email: z.string().email().optional() }).parse(req.body);
    return reply.code(201).send(await change(req, "supplier.create", (c, a) => one("INSERT INTO suppliers (company_id, name, email) VALUES ($1,$2,$3) RETURNING *", [a.companyId, b.name, b.email ?? null], c), b.name));
  });

  app.get("/api/inventory/purchase-orders", read, async (req) => ({ orders: await q(`
    SELECT po.*, s.name AS supplier, w.code AS warehouse,
           (SELECT json_build_object('id', i.id, 'status', i.status, 'step', i.current_step, 'history', i.history) FROM workflow_instances i
             WHERE i.entity_type = 'purchase_order' AND i.entity_id = po.id ORDER BY i.id DESC LIMIT 1) AS approval
      FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id
     WHERE po.company_id = $1 ORDER BY po.id DESC LIMIT 300`, [req.ctx!.companyId]) }));
  app.get("/api/inventory/purchase-orders/:id", read, async (req) => {
    const id = idOf(req);
    const po = await one("SELECT po.*, s.name AS supplier, w.name AS warehouse FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id WHERE po.company_id = $1 AND po.id = $2", [req.ctx!.companyId, id]);
    if (!po) throw notFound("Purchase order not found");
    return { ...po, lines: await q("SELECT l.*, p.sku, p.name FROM purchase_order_lines l JOIN products p ON p.id = l.product_id WHERE po_id = $1 ORDER BY l.id", [id]) };
  });
  app.post("/api/inventory/purchase-orders", write, async (req, reply) => {
    const b = z.object({ supplierId: positiveId, warehouseId: positiveId,
      lines: z.array(z.object({ productId: positiveId, quantity: z.number().positive(), unitCost: z.number().min(0).optional() })).min(1).max(100) }).parse(req.body);
    return reply.code(201).send(await change(req, "po.create", (c, a) => createPurchaseOrder(c, a, b), (r) => r.number));
  });
  app.post("/api/inventory/purchase-orders/:id/receive", write, async (req) => {
    const id = idOf(req);
    await change(req, "po.receive", (c, a) => receivePurchaseOrder(c, a, id), `po:${id}`);
    return { ok: true };
  });
  app.post("/api/inventory/purchase-orders/:id/cancel", manage, async (req) => {
    const id = idOf(req);
    await change(req, "po.cancel", (c, a) => cancelPurchaseOrder(c, a, id), `po:${id}`);
    return { ok: true };
  });
}
