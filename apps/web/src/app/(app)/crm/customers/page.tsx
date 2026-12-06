"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { ago, date, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, useAction } from "@/components/ui";

interface Customer { id: number; name: string; email: string | null; phone: string | null; open_balance: number; invoices: number; lifetime_value: number; open_deals: number }

export default function CustomersPage() {
  const customers = useApi<{ customers: Customer[] }>("/api/crm/customers");
  const [adding, setAdding] = useState(false), [openId, setOpenId] = useState<number | null>(null);
  const canWrite = useCan("crm.write");
  return (
    <>
      <PageHeader title="Customers" subtitle="Everyone you sell to, with their deals, quotes, invoices and history"
        actions={canWrite && <button className="btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> New customer</button>} />
      <Card pad={false}>
        <Table rows={customers.data?.customers} onRow={(c) => setOpenId(c.id)} columns={[
          { key: "name", label: "Customer", render: (c) => <><div className="font-medium">{c.name}</div><div className="text-xs text-muted">{c.email}</div></> },
          { key: "open_deals", label: "Open deals", align: "right" },
          { key: "invoices", label: "Invoices", align: "right" },
          { key: "lifetime_value", label: "Lifetime value", align: "right", render: (c) => money(c.lifetime_value) },
          { key: "open_balance", label: "Open balance", align: "right", render: (c) => <span className={c.open_balance ? "font-medium" : "text-muted"}>{money(c.open_balance, true)}</span> },
        ]} />
      </Card>
      {adding && <NewCustomer onClose={() => setAdding(false)} onDone={customers.reload} />}
      {openId && <CustomerDetail id={openId} onClose={() => setOpenId(null)} />}
    </>
  );
}

function NewCustomer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(""), [email, setEmail] = useState(""), [phone, setPhone] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open title="New customer" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/crm/customers", { method: "POST", json: { name, email: email || undefined, phone: phone || undefined } }), () => { onDone(); onClose(); }); }}>
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Billing email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label="Phone"><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        </div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function CustomerDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const { data } = useApi(`/api/crm/customers/${id}`);
  return (
    <Modal open title={data?.name ?? "Customer"} onClose={onClose} wide>
      {!data ? <p className="text-sm text-muted">Loading…</p> : (
        <div className="grid gap-5 text-sm md:grid-cols-2">
          <section>
            <h3 className="mb-2 font-semibold">Opportunities</h3>
            {data.opportunities.length ? data.opportunities.map((o: { id: number; name: string; stage: string; amount: number }) => <div key={o.id} className="flex justify-between border-b border-line/60 py-1"><span>{o.name} <Badge>{o.stage}</Badge></span><span className="tabular-nums">{money(o.amount)}</span></div>) : <p className="text-muted">None</p>}
            <h3 className="mb-2 mt-4 font-semibold">Quotations</h3>
            {data.quotations.length ? data.quotations.map((q: { id: number; number: string; status: string; total: number }) => <div key={q.id} className="flex justify-between border-b border-line/60 py-1"><span className="mono">{q.number} <Badge>{q.status}</Badge></span><span className="tabular-nums">{money(q.total, true)}</span></div>) : <p className="text-muted">None</p>}
          </section>
          <section>
            <h3 className="mb-2 font-semibold">Recent invoices</h3>
            {data.invoices.length ? data.invoices.slice(0, 8).map((i: { id: number; number: string; status: string; total: number; issue_date: string }) => <div key={i.id} className="flex justify-between border-b border-line/60 py-1"><span><span className="mono">{i.number}</span> <span className="text-muted">{date(i.issue_date)}</span> <Badge>{i.status}</Badge></span><span className="tabular-nums">{money(i.total, true)}</span></div>) : <p className="text-muted">None</p>}
            <h3 className="mb-2 mt-4 font-semibold">Activity</h3>
            {data.activities.length ? data.activities.slice(0, 8).map((a: { id: number; kind: string; subject: string; owner: string; done_at: string | null; due_at: string | null; created_at: string }) => <div key={a.id} className="border-b border-line/60 py-1"><Badge tone="accent">{a.kind}</Badge> {a.subject} <span className="text-xs text-muted">· {a.owner} · {ago(a.done_at ?? a.due_at ?? a.created_at)}</span></div>) : <p className="text-muted">None</p>}
          </section>
        </div>
      )}
    </Modal>
  );
}
