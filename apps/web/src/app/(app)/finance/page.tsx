"use client";
import { Plus } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money, today } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, useAction } from "@/components/ui";
import { blankLine, ItemsTable, LineItems, toPayload, useCatalog, type Line } from "@/components/lines";

interface Invoice { id: number; number: string; customer: string; project: string | null; issue_date: string; due_date: string; status: string; subtotal: number; tax: number; total: number; paid: number; overdue: boolean }
const FILTERS = [{ id: "", label: "All" }, { id: "open", label: "Open" }, { id: "overdue", label: "Overdue" }, { id: "paid", label: "Paid" }] as const;

function InvoicesPage() {
  const [filter, setFilter] = useState(useSearchParams().get("status") ?? "");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const invoices = useApi<{ invoices: Invoice[] }>(`/api/finance/invoices${filter ? `?status=${filter}` : ""}`);
  const canEdit = useCan("finance.write");

  return (
    <>
      <PageHeader title="Invoices" subtitle="Bill customers, record payments and track what's owed. Tax is added per line."
        actions={canEdit && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> New invoice</button>} />
      <Card pad={false} title={<div className="flex gap-1">{FILTERS.map((f) => <button key={f.id} onClick={() => setFilter(f.id)} className={filter === f.id ? "btn-secondary px-2.5 py-1 text-xs" : "btn-ghost px-2.5 py-1 text-xs"}>{f.label}</button>)}</div>}>
        <Table rows={invoices.data?.invoices} onRow={(r) => setOpenId(r.id)} columns={[
          { key: "number", label: "Invoice", className: "mono" },
          { key: "customer", label: "Customer", render: (r) => <>{r.customer}{r.project && <span className="ml-1.5 mono text-xs text-muted">{r.project}</span>}</> },
          { key: "issue_date", label: "Issued", render: (r) => date(r.issue_date) },
          { key: "due_date", label: "Due", render: (r) => <span className={r.overdue ? "text-bad" : ""}>{date(r.due_date)}</span> },
          { key: "status", label: "Status", render: (r) => <Badge>{r.overdue ? "overdue" : r.status}</Badge> },
          { key: "total", label: "Total", align: "right", render: (r) => money(r.total, true) },
          { key: "open", label: "Balance due", align: "right", render: (r) => money(r.total - r.paid, true) },
        ]} />
      </Card>
      {creating && <NewInvoice onClose={() => setCreating(false)} onDone={invoices.reload} />}
      {openId && <InvoiceDetail id={openId} onClose={() => setOpenId(null)} onChange={invoices.reload} />}
    </>
  );
}
export default function Page() { return <Suspense><InvoicesPage /></Suspense>; }

function NewInvoice({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { products, taxRates, warehouses } = useCatalog();
  const customers = useApi<{ customers: { id: number; name: string }[] }>("/api/crm/customers").data?.customers ?? [];
  const [customerId, setCustomerId] = useState(""), [warehouseId, setWarehouseId] = useState(""), [dueDays, setDueDays] = useState("30");
  const [lines, setLines] = useState<Line[]>([{ ...blankLine }]);
  const { busy, error, run } = useAction();
  const wh = warehouses.find((w) => String(w.id) === (warehouseId || String(warehouses[0]?.id)));
  return (
    <Modal open title="New invoice" onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/finance/invoices", { method: "POST", json: { customerId: Number(customerId), dueDays: Number(dueDays), warehouseId: wh?.id, lines: toPayload(lines) } }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Customer"><select className="input" value={customerId} onChange={(e) => setCustomerId(e.target.value)} required><option value="">Choose…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Ship from"><select className="input" value={wh?.id ?? ""} onChange={(e) => setWarehouseId(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></Field>
          <Field label="Payment terms (days)"><input className="input" type="number" min={0} max={365} value={dueDays} onChange={(e) => setDueDays(e.target.value)} /></Field>
        </div>
        <LineItems lines={lines} setLines={setLines} warehouseCode={wh?.code} products={products} taxRates={taxRates} />
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Issue invoice</button></div>
      </form>
    </Modal>
  );
}

function InvoiceDetail({ id, onClose, onChange }: { id: number; onClose: () => void; onChange: () => void }) {
  const { data, reload } = useApi(`/api/finance/invoices/${id}`);
  const [amount, setAmount] = useState(""), [paidOn, setPaidOn] = useState(today()), [method, setMethod] = useState("bank_transfer");
  const { busy, error, run } = useAction();
  const canPay = useCan("finance.write");
  const open = data ? data.total - data.paid : 0;
  return (
    <Modal open title={data ? `Invoice ${data.number}` : "Invoice"} onClose={onClose} wide>
      {!data ? <p className="text-sm text-muted">Loading…</p> : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap justify-between gap-2">
            <div><div className="font-medium">{data.customer}</div><div className="text-muted">{data.customer_email}</div></div>
            <div className="text-right"><Badge>{data.status}</Badge><div className="mt-1 text-muted">Issued {date(data.issue_date)} · due {date(data.due_date)}</div></div>
          </div>
          <ItemsTable items={data.items} subtotal={data.subtotal} tax={data.tax} total={data.total} paid={data.paid} />
          {data.payments.length > 0 && <div className="text-xs text-muted">Payments: {data.payments.map((p: { id: number; amount: number; paid_on: string; method: string }) => `${money(p.amount, true)} on ${date(p.paid_on)} (${p.method.replace("_", " ")})`).join(" · ")}</div>}
          {canPay && open > 0 && data.status !== "void" && (
            <form className="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-2 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/finance/invoices/${id}/payments`, { method: "POST", json: { amount: Number(amount), date: paidOn, method } }), () => { setAmount(""); reload(); onChange(); }); }}>
              <Field label="Amount"><input className="input" type="number" min={0.01} step="0.01" max={open} placeholder={open.toFixed(2)} value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
              <Field label="Received on"><input className="input" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
              <Field label="Method"><select className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="bank_transfer">Bank transfer</option><option value="card">Card</option><option value="check">Check</option><option value="cash">Cash</option></select></Field>
              <button className="btn-ok" disabled={busy}>Record</button>
            </form>
          )}
          <ErrorNote error={error} />
        </div>
      )}
    </Modal>
  );
}
