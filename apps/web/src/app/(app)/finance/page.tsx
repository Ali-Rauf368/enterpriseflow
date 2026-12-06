"use client";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money, today } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, Tabs, useAction } from "@/components/ui";

interface Invoice { id: number; number: string; customer: string; issue_date: string; due_date: string; status: string; total: number; paid: number; overdue: boolean }
interface Customer { id: number; name: string; email: string | null; open_balance: number; invoices: number }
interface Product { id: number; sku: string; name: string; unit_price: number; by_warehouse: Record<string, number> }

const FILTERS = [{ id: "", label: "All" }, { id: "open", label: "Open" }, { id: "overdue", label: "Overdue" }, { id: "paid", label: "Paid" }] as const;

export default function FinancePage() {
  const [tab, setTab] = useState<"invoices" | "customers">("invoices");
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const invoices = useApi<{ invoices: Invoice[] }>(`/api/finance/invoices${filter ? `?status=${filter}` : ""}`);
  const customers = useApi<{ customers: Customer[] }>("/api/finance/customers");
  const canEdit = useCan("staff");
  const reload = () => { invoices.reload(); customers.reload(); };

  return (
    <>
      <PageHeader title="Invoices & customers" subtitle="Bill customers, record payments and track what's owed"
        actions={canEdit && (tab === "invoices"
          ? <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> New invoice</button>
          : <button className="btn-primary" onClick={() => setAddingCustomer(true)}><Plus size={16} /> New customer</button>)} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "invoices", label: "Invoices" }, { id: "customers", label: "Customers" }]} />

      {tab === "invoices" ? (
        <Card pad={false} title={<div className="flex gap-1">{FILTERS.map((f) => <button key={f.id} onClick={() => setFilter(f.id)} className={filter === f.id ? "btn-secondary px-2.5 py-1 text-xs" : "btn-ghost px-2.5 py-1 text-xs"}>{f.label}</button>)}</div>}>
          <Table rows={invoices.data?.invoices} onRow={(r) => setOpenId(r.id)} columns={[
            { key: "number", label: "Invoice", className: "mono" },
            { key: "customer", label: "Customer" },
            { key: "issue_date", label: "Issued", render: (r) => date(r.issue_date) },
            { key: "due_date", label: "Due", render: (r) => <span className={r.overdue ? "text-bad" : ""}>{date(r.due_date)}</span> },
            { key: "status", label: "Status", render: (r) => <Badge>{r.overdue ? "overdue" : r.status}</Badge> },
            { key: "total", label: "Total", align: "right", render: (r) => money(r.total, true) },
            { key: "open", label: "Balance due", align: "right", render: (r) => money(r.total - r.paid, true) },
          ]} />
        </Card>
      ) : (
        <Card pad={false}>
          <Table rows={customers.data?.customers} columns={[
            { key: "name", label: "Customer" },
            { key: "email", label: "Email", render: (r) => <span className="text-muted">{r.email ?? "—"}</span> },
            { key: "invoices", label: "Invoices", align: "right" },
            { key: "open_balance", label: "Open balance", align: "right", render: (r) => money(r.open_balance, true) },
          ]} />
        </Card>
      )}

      {creating && <NewInvoice customers={customers.data?.customers ?? []} onClose={() => setCreating(false)} onDone={reload} />}
      {addingCustomer && <NewCustomer onClose={() => setAddingCustomer(false)} onDone={reload} />}
      {openId && <InvoiceDetail id={openId} onClose={() => setOpenId(null)} onChange={reload} />}
    </>
  );
}

function NewCustomer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(""), [email, setEmail] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open title="New customer" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/finance/customers", { method: "POST", json: { name, email: email || undefined } }), () => { onDone(); onClose(); }); }}>
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus /></Field>
        <Field label="Billing email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

type Line = { productId: string; description: string; quantity: string; unitPrice: string };
const blank: Line = { productId: "", description: "", quantity: "1", unitPrice: "" };

function NewInvoice({ customers, onClose, onDone }: { customers: Customer[]; onClose: () => void; onDone: () => void }) {
  const products = useApi<{ products: Product[] }>("/api/inventory/products").data?.products ?? [];
  const warehouses = useApi<{ warehouses: { id: number; code: string; name: string }[] }>("/api/inventory/warehouses").data?.warehouses ?? [];
  const [customerId, setCustomerId] = useState(""), [warehouseId, setWarehouseId] = useState("1"), [dueDays, setDueDays] = useState("30");
  const [lines, setLines] = useState<Line[]>([{ ...blank }]);
  const { busy, error, run } = useAction();
  const wh = warehouses.find((w) => String(w.id) === warehouseId);
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const priceOf = (l: Line) => (l.unitPrice !== "" ? Number(l.unitPrice) : products.find((p) => String(p.id) === l.productId)?.unit_price ?? 0);
  const total = lines.reduce((s, l) => s + Number(l.quantity || 0) * priceOf(l), 0);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      customerId: Number(customerId), dueDays: Number(dueDays), warehouseId: Number(warehouseId),
      lines: lines.map((l) => ({ productId: l.productId ? Number(l.productId) : undefined, description: l.description || undefined, quantity: Number(l.quantity), unitPrice: l.unitPrice !== "" ? Number(l.unitPrice) : undefined })),
    };
    run(() => api("/api/finance/invoices", { method: "POST", json: body }), () => { onDone(); onClose(); });
  }

  return (
    <Modal open title="New invoice" onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Customer"><select className="input" value={customerId} onChange={(e) => setCustomerId(e.target.value)} required><option value="">Choose…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Ship from"><select className="input" value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></Field>
          <Field label="Terms (days)"><input className="input" type="number" min={0} max={365} value={dueDays} onChange={(e) => setDueDays(e.target.value)} /></Field>
        </div>
        <div className="space-y-2">
          <div className="label">Lines</div>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[1fr_70px_90px_auto] items-start gap-2">
              <div className="space-y-1">
                <select className="input" value={l.productId} onChange={(e) => set(i, { productId: e.target.value, unitPrice: "" })}>
                  <option value="">Service / other…</option>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.sku} · {p.name} ({wh ? (p.by_warehouse[wh.code] ?? 0) : 0} in stock)</option>)}
                </select>
                {!l.productId && <input className="input" placeholder="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} required />}
              </div>
              <input className="input" type="number" min={0.001} step="any" aria-label="Quantity" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} required />
              <input className="input" type="number" min={0} step="0.01" aria-label="Unit price" placeholder={l.productId ? String(priceOf(l)) : "Price"} value={l.unitPrice} onChange={(e) => set(i, { unitPrice: e.target.value })} required={!l.productId} />
              <button type="button" className="btn-ghost p-2" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
            </div>
          ))}
          <button type="button" className="btn-ghost text-xs" onClick={() => setLines([...lines, { ...blank }])}><Plus size={14} /> Add line</button>
        </div>
        <div className="flex items-center justify-between border-t border-line pt-3 text-sm"><span className="text-muted">Total</span><span className="text-lg font-semibold tabular-nums">{money(total, true)}</span></div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Issue invoice</button></div>
      </form>
    </Modal>
  );
}

function InvoiceDetail({ id, onClose, onChange }: { id: number; onClose: () => void; onChange: () => void }) {
  const { data, reload } = useApi(`/api/finance/invoices/${id}`);
  const [amount, setAmount] = useState(""), [paidOn, setPaidOn] = useState(today());
  const { busy, error, run } = useAction();
  const canPay = useCan("staff");
  const open = data ? data.total - data.paid : 0;
  return (
    <Modal open title={data ? `Invoice ${data.number}` : "Invoice"} onClose={onClose}>
      {!data ? <p className="text-sm text-muted">Loading…</p> : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap justify-between gap-2">
            <div><div className="font-medium">{data.customer}</div><div className="text-muted">{data.customer_email}</div></div>
            <div className="text-right"><Badge>{data.status}</Badge><div className="mt-1 text-muted">Issued {date(data.issue_date)} · due {date(data.due_date)}</div></div>
          </div>
          <table className="w-full">
            <tbody>
              {data.lines.map((l: { id: number; description: string; quantity: number; unit_price: number }) => (
                <tr key={l.id} className="border-b border-line/70"><td className="py-1.5">{l.description}</td><td className="py-1.5 text-right text-muted">{l.quantity} × {money(l.unit_price, true)}</td><td className="py-1.5 text-right tabular-nums">{money(l.quantity * l.unit_price, true)}</td></tr>
              ))}
              <tr><td colSpan={2} className="pt-2 text-right text-muted">Total</td><td className="pt-2 text-right font-semibold tabular-nums">{money(data.total, true)}</td></tr>
              <tr><td colSpan={2} className="text-right text-muted">Paid</td><td className="text-right tabular-nums">{money(data.paid, true)}</td></tr>
              <tr><td colSpan={2} className="text-right font-medium">Balance due</td><td className="text-right font-semibold tabular-nums">{money(open, true)}</td></tr>
            </tbody>
          </table>
          {data.payments.length > 0 && <div className="text-xs text-muted">Payments: {data.payments.map((p: { id: number; amount: number; paid_on: string }) => `${money(p.amount, true)} on ${date(p.paid_on)}`).join(" · ")}</div>}
          {canPay && open > 0 && data.status !== "void" && (
            <form className="flex items-end gap-2 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/finance/invoices/${id}/payments`, { method: "POST", json: { amount: Number(amount), date: paidOn } }), () => { setAmount(""); reload(); onChange(); }); }}>
              <Field label="Payment amount"><input className="input" type="number" min={0.01} step="0.01" max={open} placeholder={open.toFixed(2)} value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
              <Field label="Received on"><input className="input" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
              <button className="btn-ok shrink-0" disabled={busy}>Record payment</button>
            </form>
          )}
          <ErrorNote error={error} />
        </div>
      )}
    </Modal>
  );
}
