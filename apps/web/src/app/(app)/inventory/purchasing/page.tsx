"use client";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money, num } from "@/lib/format";
import { useCan } from "@/lib/session";
import { ActionButton, ApprovalTrail, Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, Tabs, useAction, type Approval } from "@/components/ui";
import type { Product } from "@/components/lines";

interface PO { id: number; number: string; supplier: string; warehouse: string; status: string; total: number; created_by: string; created_at: string; approval: Approval | null }
interface Supplier { id: number; name: string; email: string | null; orders: number; purchased: number }

export default function PurchasingPage() {
  const [tab, setTab] = useState<"orders" | "suppliers">("orders");
  const [creating, setCreating] = useState(false), [addingSupplier, setAddingSupplier] = useState(false);
  const orders = useApi<{ orders: PO[] }>("/api/inventory/purchase-orders");
  const suppliers = useApi<{ suppliers: Supplier[] }>("/api/inventory/suppliers");
  const canWrite = useCan("inventory.write"), canManage = useCan("inventory.manage");
  const reload = () => { orders.reload(); suppliers.reload(); };

  return (
    <>
      <PageHeader title="Purchasing" subtitle="New orders go through the purchase-order approval workflow. Receiving adds stock and books the supplier bill."
        actions={tab === "orders" ? canWrite && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> New purchase order</button>
          : canManage && <button className="btn-primary" onClick={() => setAddingSupplier(true)}><Plus size={16} /> New supplier</button>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "orders", label: "Purchase orders" }, { id: "suppliers", label: "Suppliers" }]} />
      {tab === "orders" ? (
        <Card pad={false}>
          <Table rows={orders.data?.orders} columns={[
            { key: "number", label: "PO", className: "mono" },
            { key: "supplier", label: "Supplier" },
            { key: "warehouse", label: "Deliver to", className: "mono" },
            { key: "created_at", label: "Raised", render: (o) => <><div>{date(o.created_at)}</div><div className="text-xs text-muted">{o.created_by}</div></> },
            { key: "status", label: "Status", render: (o) => <><Badge>{o.status}</Badge><ApprovalTrail a={o.approval} /></> },
            { key: "total", label: "Total", align: "right", render: (o) => money(o.total, true) },
            { key: "actions", label: "", align: "right", render: (o) => (
              <div className="flex justify-end gap-1.5">
                {o.status === "approved" && canWrite && <ActionButton path={`/api/inventory/purchase-orders/${o.id}/receive`} label="Receive goods" variant="btn-primary" onDone={reload} confirm={`Receive ${o.number} into ${o.warehouse}? This adds stock and books ${money(o.total, true)} payable.`} />}
                {(o.status === "pending_approval" || o.status === "approved") && canManage && <ActionButton path={`/api/inventory/purchase-orders/${o.id}/cancel`} label="Cancel" variant="btn-ghost" onDone={reload} confirm={`Cancel ${o.number}?`} />}
              </div>
            ) },
          ]} />
        </Card>
      ) : (
        <Card pad={false}>
          <Table rows={suppliers.data?.suppliers} columns={[
            { key: "name", label: "Supplier" }, { key: "email", label: "Email", render: (s) => <span className="text-muted">{s.email ?? "—"}</span> },
            { key: "orders", label: "Orders", align: "right" }, { key: "purchased", label: "Received value", align: "right", render: (s) => money(s.purchased) },
          ]} />
        </Card>
      )}
      {creating && <NewPO suppliers={suppliers.data?.suppliers ?? []} onClose={() => setCreating(false)} onDone={reload} />}
      {addingSupplier && <NewSupplier onClose={() => setAddingSupplier(false)} onDone={reload} />}
    </>
  );
}

function NewSupplier({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(""), [email, setEmail] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open title="New supplier" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/inventory/suppliers", { method: "POST", json: { name, email: email || undefined } }), () => { onDone(); onClose(); }); }}>
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus /></Field>
        <Field label="Orders email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function NewPO({ suppliers, onClose, onDone }: { suppliers: Supplier[]; onClose: () => void; onDone: () => void }) {
  const products = useApi<{ products: Product[] }>("/api/inventory/products").data?.products ?? [];
  const warehouses = useApi<{ warehouses: { id: number; code: string }[] }>("/api/inventory/warehouses").data?.warehouses ?? [];
  const [supplierId, setSupplierId] = useState(""), [warehouseId, setWarehouseId] = useState("");
  const [lines, setLines] = useState([{ productId: "", quantity: "", unitCost: "" }]);
  const { busy, error, run } = useAction();
  const [result, setResult] = useState<string | null>(null);
  const set = (i: number, p: Partial<(typeof lines)[0]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  const costOf = (l: (typeof lines)[0]) => (l.unitCost !== "" ? Number(l.unitCost) : products.find((p) => String(p.id) === l.productId)?.unit_cost ?? 0);
  const total = lines.reduce((s, l) => s + Number(l.quantity || 0) * costOf(l), 0);
  const fillLowStock = () => {
    const low = products.filter((p) => p.available <= p.reorder_level);
    if (low.length) setLines(low.map((p) => ({ productId: String(p.id), quantity: String(Math.max(1, Math.round(p.reorder_level * 2 - p.available))), unitCost: "" })));
  };
  const whId = warehouseId || String(warehouses[0]?.id ?? "");
  if (result) return <Modal open title="Purchase order raised" onClose={() => { onDone(); onClose(); }}><p className="text-sm">{result}</p><div className="mt-4 flex justify-end"><button className="btn-primary" onClick={() => { onDone(); onClose(); }}>Done</button></div></Modal>;
  return (
    <Modal open title="New purchase order" onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(async () => {
        const r = await api<{ number: string; status: string }>("/api/inventory/purchase-orders", { method: "POST", json: { supplierId: Number(supplierId), warehouseId: Number(whId), lines: lines.map((l) => ({ productId: Number(l.productId), quantity: Number(l.quantity), unitCost: l.unitCost !== "" ? Number(l.unitCost) : undefined })) } });
        setResult(r.status === "approved" ? `${r.number} needed no approval and is ready to receive.` : `${r.number} is waiting for approval. Approvers have been notified.`);
      }); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Supplier"><select className="input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required><option value="">Choose…</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
          <Field label="Deliver to"><select className="input" value={whId} onChange={(e) => setWarehouseId(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></Field>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between"><span className="label">Lines</span><button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={fillLowStock}>Fill with low-stock items</button></div>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[1fr_80px_90px_auto] gap-2">
              <select className="input" aria-label="Product" value={l.productId} onChange={(e) => set(i, { productId: e.target.value })} required><option value="">Product…</option>{products.map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name} ({num(p.available)} available)</option>)}</select>
              <input className="input" type="number" min={1} placeholder="Qty" aria-label="Quantity" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} required />
              <input className="input" type="number" min={0} step="0.01" aria-label="Unit cost" placeholder={l.productId ? String(costOf(l)) : "Cost"} value={l.unitCost} onChange={(e) => set(i, { unitCost: e.target.value })} />
              <button type="button" className="btn-ghost p-2" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
            </div>
          ))}
          <button type="button" className="btn-ghost text-xs" onClick={() => setLines([...lines, { productId: "", quantity: "", unitCost: "" }])}><Plus size={14} /> Add line</button>
        </div>
        <div className="flex justify-between border-t border-line pt-3 text-sm"><span className="text-muted">Total</span><span className="text-lg font-semibold tabular-nums">{money(total, true)}</span></div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Raise order</button></div>
      </form>
    </Modal>
  );
}
