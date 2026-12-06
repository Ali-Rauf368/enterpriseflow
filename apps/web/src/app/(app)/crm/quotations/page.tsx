"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money, num } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, useAction } from "@/components/ui";
import { blankLine, ItemsTable, LineItems, toPayload, useCatalog, type Line } from "@/components/lines";

interface Quote { id: number; number: string; customer: string; opportunity: string | null; status: string; issue_date: string; valid_until: string; total: number; invoice_number: string | null }

export default function QuotationsPage() {
  const quotes = useApi<{ quotations: Quote[] }>("/api/crm/quotations");
  const [creating, setCreating] = useState(false), [openId, setOpenId] = useState<number | null>(null);
  const canWrite = useCan("crm.write");
  return (
    <>
      <PageHeader title="Quotations" subtitle="Draft → sent → accepted (stock is reserved until the quote expires) → converted to an invoice"
        actions={canWrite && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> New quotation</button>} />
      <Card pad={false}>
        <Table rows={quotes.data?.quotations} onRow={(r) => setOpenId(r.id)} columns={[
          { key: "number", label: "Quote", className: "mono" },
          { key: "customer", label: "Customer", render: (r) => <><div>{r.customer}</div>{r.opportunity && <div className="text-xs text-muted">{r.opportunity}</div>}</> },
          { key: "issue_date", label: "Issued", render: (r) => date(r.issue_date) },
          { key: "valid_until", label: "Valid until", render: (r) => date(r.valid_until) },
          { key: "status", label: "Status", render: (r) => <><Badge>{r.status}</Badge>{r.invoice_number && <span className="ml-1.5 mono text-xs text-muted">{r.invoice_number}</span>}</> },
          { key: "total", label: "Total", align: "right", render: (r) => money(r.total, true) },
        ]} />
      </Card>
      {creating && <NewQuote onClose={() => setCreating(false)} onDone={quotes.reload} />}
      {openId && <QuoteDetail id={openId} onClose={() => setOpenId(null)} onChange={quotes.reload} />}
    </>
  );
}

function NewQuote({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { products, taxRates, warehouses } = useCatalog();
  const customers = useApi<{ customers: { id: number; name: string }[] }>("/api/crm/customers").data?.customers ?? [];
  const opps = useApi<{ opportunities: { id: number; name: string; customer_id: number; stage: string }[] }>("/api/crm/opportunities").data?.opportunities ?? [];
  const [customerId, setCustomerId] = useState(""), [opportunityId, setOpp] = useState(""), [warehouseId, setWh] = useState(""), [validDays, setValid] = useState("30");
  const [lines, setLines] = useState<Line[]>([{ ...blankLine }]);
  const { busy, error, run } = useAction();
  const wh = warehouses.find((w) => String(w.id) === (warehouseId || String(warehouses[0]?.id)));
  return (
    <Modal open title="New quotation" onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/crm/quotations", { method: "POST", json: { customerId: Number(customerId), opportunityId: opportunityId ? Number(opportunityId) : undefined, warehouseId: wh?.id, validDays: Number(validDays), lines: toPayload(lines) } }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-4 gap-3">
          <Field label="Customer"><select className="input" value={customerId} onChange={(e) => { setCustomerId(e.target.value); setOpp(""); }} required><option value="">Choose…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Opportunity"><select className="input" value={opportunityId} onChange={(e) => setOpp(e.target.value)}><option value="">—</option>{opps.filter((o) => String(o.customer_id) === customerId && !["won", "lost"].includes(o.stage)).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
          <Field label="Ship from"><select className="input" value={wh?.id ?? ""} onChange={(e) => setWh(e.target.value)}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></Field>
          <Field label="Valid for (days)"><input className="input" type="number" min={1} max={365} value={validDays} onChange={(e) => setValid(e.target.value)} /></Field>
        </div>
        <LineItems lines={lines} setLines={setLines} warehouseCode={wh?.code} products={products} taxRates={taxRates} />
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save draft</button></div>
      </form>
    </Modal>
  );
}

function QuoteDetail({ id, onClose, onChange }: { id: number; onClose: () => void; onChange: () => void }) {
  const { data, reload } = useApi(`/api/crm/quotations/${id}`);
  const { busy, error, run } = useAction();
  const canWrite = useCan("crm.write");
  const act = (action: string) => run(() => api(`/api/crm/quotations/${id}/${action}`, { method: "POST", json: {} }), () => { reload(); onChange(); });
  const s = data?.status;
  return (
    <Modal open title={data ? `Quotation ${data.number}` : "Quotation"} onClose={onClose} wide>
      {!data ? <p className="text-sm text-muted">Loading…</p> : (
        <div className="space-y-4 text-sm">
          <div className="flex flex-wrap justify-between gap-2">
            <div><div className="font-medium">{data.customer}</div><div className="text-muted">Ships from {data.warehouse ?? "—"}</div></div>
            <div className="text-right"><Badge>{data.status}</Badge><div className="mt-1 text-muted">Issued {date(data.issue_date)} · valid until {date(data.valid_until)}</div></div>
          </div>
          <ItemsTable items={data.items} subtotal={data.subtotal} tax={data.tax} total={data.total} />
          {data.reservations.length > 0 && (
            <div className="rounded-lg bg-raised p-3 text-xs">
              <div className="mb-1 font-medium">Stock reservations</div>
              {data.reservations.map((r: { id: number; sku: string; quantity: number; status: string; expires_at: string }) => <div key={r.id}>{r.sku}: {num(r.quantity)} · <Badge tone={r.status === "active" ? "info" : "subtle"}>{r.status}</Badge> {r.status === "active" && `until ${date(r.expires_at)}`}</div>)}
            </div>
          )}
          {canWrite && (
            <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
              {s === "draft" && <button className="btn-secondary" disabled={busy} onClick={() => act("send")}>Mark as sent</button>}
              {(s === "draft" || s === "sent") && <button className="btn-ok" disabled={busy} onClick={() => act("accept")}>Customer accepted</button>}
              {(s === "draft" || s === "sent" || s === "accepted") && <button className="btn-ghost" disabled={busy} onClick={() => act("reject")}>Rejected</button>}
              {s === "accepted" && <button className="btn-primary" disabled={busy} onClick={() => act("convert")}>Convert to invoice</button>}
            </div>
          )}
          <ErrorNote error={error} />
        </div>
      )}
    </Modal>
  );
}
