"use client";
import { ArrowLeftRight, Plus } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { money, num } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Stat, Table, Tabs, useAction } from "@/components/ui";

interface Product { id: number; sku: string; name: string; unit_cost: number; unit_price: number; reorder_level: number; on_hand: number; reserved: number; available: number; stock_value: number; by_warehouse: Record<string, number>; reserved_by_warehouse: Record<string, number> }
interface Reservation { id: number; sku: string; product: string; warehouse: string; quotation: string; customer: string; quantity: number; status: string; expires_at: string }
interface Warehouse { id: number; code: string; name: string; units: number; stock_value: number }
interface Movement { id: number; created_at: string; sku: string; product: string; warehouse: string; quantity: number; reason: string; reference: string }

export default function InventoryPage() {
  const [tab, setTab] = useState<"products" | "movements" | "reservations">("products");
  const [adding, setAdding] = useState(false), [moving, setMoving] = useState(false);
  const products = useApi<{ products: Product[] }>("/api/inventory/products");
  const warehouses = useApi<{ warehouses: Warehouse[] }>("/api/inventory/warehouses");
  const movements = useApi<{ movements: Movement[] }>(tab === "movements" ? "/api/inventory/movements" : null);
  const reservations = useApi<{ reservations: Reservation[] }>(tab === "reservations" ? "/api/inventory/reservations" : null);
  const canStaff = useCan("inventory.write"), canManage = useCan("inventory.manage");
  const reload = () => { products.reload(); warehouses.reload(); movements.reload(); };
  const whs = warehouses.data?.warehouses ?? [];

  return (
    <>
      <PageHeader title="Inventory" subtitle="Stock on hand by warehouse, valued at cost"
        actions={<>
          {canStaff && <button className="btn-secondary" onClick={() => setMoving(true)}><ArrowLeftRight size={16} /> Transfer</button>}
          {canManage && <button className="btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> New product</button>}
        </>} />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {whs.map((w) => <Stat key={w.id} label={`${w.code} · ${w.name}`} value={money(w.stock_value)} hint={`${num(w.units)} units`} />)}
        <Stat label="Low stock SKUs" value={num(products.data?.products.filter((p) => p.available <= p.reorder_level).length)} hint="Available stock at or below reorder level" tone="warn" />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "products", label: "Products" }, { id: "movements", label: "Stock movements" }, { id: "reservations", label: "Reservations" }]} />
      {tab === "products" ? (
        <Card pad={false}>
          <Table rows={products.data?.products} columns={[
            { key: "sku", label: "SKU", className: "mono" },
            { key: "name", label: "Product" },
            ...whs.map((w) => ({ key: w.code, label: w.code, align: "right" as const, render: (p: Product) => num(p.by_warehouse[w.code] ?? 0) })),
            { key: "on_hand", label: "On hand", align: "right", render: (p) => num(p.on_hand) },
            { key: "reserved", label: "Reserved", align: "right", render: (p) => p.reserved ? <span className="text-info">{num(p.reserved)}</span> : <span className="text-subtle">0</span> },
            { key: "available", label: "Available", align: "right", render: (p) => <span className={p.available <= p.reorder_level ? "font-medium text-warn" : "font-medium"}>{num(p.available)}</span> },
            { key: "reorder_level", label: "Reorder at", align: "right", render: (p) => num(p.reorder_level) },
            { key: "unit_cost", label: "Cost", align: "right", render: (p) => money(p.unit_cost, true) },
            { key: "unit_price", label: "Price", align: "right", render: (p) => money(p.unit_price, true) },
            { key: "stock_value", label: "Value", align: "right", render: (p) => money(p.stock_value) },
          ]} />
        </Card>
      ) : tab === "reservations" ? (
        <Card pad={false}>
          <Table rows={reservations.data?.reservations} empty="No stock is reserved. Accepting a quotation reserves its items." columns={[
            { key: "quotation", label: "Quotation", className: "mono" },
            { key: "customer", label: "Customer" },
            { key: "product", label: "Product", render: (r) => <><span className="mono text-xs text-muted">{r.sku}</span> {r.product}</> },
            { key: "warehouse", label: "Warehouse", className: "mono" },
            { key: "quantity", label: "Qty", align: "right", render: (r) => num(r.quantity) },
            { key: "status", label: "Status", render: (r) => <Badge tone={r.status === "active" ? "info" : "subtle"}>{r.status}</Badge> },
            { key: "expires_at", label: "Held until", render: (r) => new Date(r.expires_at).toLocaleDateString() },
          ]} />
        </Card>
      ) : (
        <Card pad={false}>
          <Table rows={movements.data?.movements} columns={[
            { key: "created_at", label: "When", render: (m) => new Date(m.created_at).toLocaleDateString() },
            { key: "product", label: "Product", render: (m) => <><span className="mono text-xs text-muted">{m.sku}</span> {m.product}</> },
            { key: "warehouse", label: "Warehouse", className: "mono" },
            { key: "reason", label: "Reason", render: (m) => <Badge tone={m.reason === "receipt" ? "ok" : m.reason === "sale" ? "info" : "subtle"}>{m.reason}</Badge> },
            { key: "reference", label: "Reference", className: "mono text-xs text-muted" },
            { key: "quantity", label: "Qty", align: "right", render: (m) => <span className={m.quantity < 0 ? "text-bad" : "text-ok"}>{m.quantity > 0 ? "+" : ""}{num(m.quantity)}</span> },
          ]} />
        </Card>
      )}
      {adding && <NewProduct onClose={() => setAdding(false)} onDone={reload} />}
      {moving && <Transfer products={products.data?.products ?? []} warehouses={whs} onClose={() => setMoving(false)} onDone={reload} />}
    </>
  );
}

function NewProduct({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ sku: "", name: "", unitCost: "", unitPrice: "", reorderLevel: "0" });
  const { busy, error, run } = useAction();
  const input = (k: keyof typeof f, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => <input className="input" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} required {...props} />;
  return (
    <Modal open title="New product" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/inventory/products", { method: "POST", json: { sku: f.sku, name: f.name, unitCost: Number(f.unitCost), unitPrice: Number(f.unitPrice), reorderLevel: Number(f.reorderLevel) } }), () => { onDone(); onClose(); }); }}>
        <Field label="SKU">{input("sku", { autoFocus: true })}</Field>
        <Field label="Name">{input("name")}</Field>
        <Field label="Unit cost">{input("unitCost", { type: "number", min: 0, step: "0.01" })}</Field>
        <Field label="Unit price">{input("unitPrice", { type: "number", min: 0, step: "0.01" })}</Field>
        <Field label="Reorder level">{input("reorderLevel", { type: "number", min: 0 })}</Field>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <p className="col-span-2 text-xs text-muted">New products start with no stock. Receive a purchase order to add some.</p>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function Transfer({ products, warehouses, onClose, onDone }: { products: Product[]; warehouses: Warehouse[]; onClose: () => void; onDone: () => void }) {
  const [productId, setProductId] = useState(""), [from, setFrom] = useState(String(warehouses[0]?.id ?? "")), [to, setTo] = useState(String(warehouses[1]?.id ?? "")), [qty, setQty] = useState("");
  const { busy, error, run } = useAction();
  const p = products.find((x) => String(x.id) === productId);
  const fromCode = warehouses.find((w) => String(w.id) === from)?.code;
  return (
    <Modal open title="Transfer stock" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/inventory/transfers", { method: "POST", json: { productId: Number(productId), fromWarehouseId: Number(from), toWarehouseId: Number(to), quantity: Number(qty) } }), () => { onDone(); onClose(); }); }}>
        <Field label="Product"><select className="input" value={productId} onChange={(e) => setProductId(e.target.value)} required><option value="">Choose…</option>{products.map((x) => <option key={x.id} value={x.id}>{x.sku} · {x.name}</option>)}</select></Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="From"><select className="input" value={from} onChange={(e) => setFrom(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></Field>
          <Field label="To"><select className="input" value={to} onChange={(e) => setTo(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></Field>
          <Field label={`Quantity${p && fromCode ? ` (${num(p.by_warehouse[fromCode] ?? 0)} available)` : ""}`}><input className="input" type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} required /></Field>
        </div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Transfer</button></div>
      </form>
    </Modal>
  );
}
