"use client";
import clsx from "clsx";
import { Check, Plus } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { ago, date, dateTime, label, money, moneyShort, pct } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Stat, Table, Tabs, useAction } from "@/components/ui";

interface Opp { id: number; name: string; customer: string; customer_id: number; owner: string | null; stage: string; amount: number; probability: number; expected_close: string | null; next_activity: string | null; lost_reason: string | null }
interface Lead { id: number; name: string; organization: string; email: string | null; source: string; status: string; estimated_value: number; owner: string | null; created_at: string }
interface Activity { id: number; kind: string; subject: string; notes: string; due_at: string | null; done_at: string | null; owner: string | null; customer: string | null; opportunity: string | null; lead: string | null }
const OPEN = ["prospecting", "qualification", "proposal", "negotiation"] as const;

export default function CrmPage() {
  const [tab, setTab] = useState<"pipeline" | "leads" | "activities">("pipeline");
  const opps = useApi<{ opportunities: Opp[] }>("/api/crm/opportunities");
  const leads = useApi<{ leads: Lead[] }>("/api/crm/leads");
  const acts = useApi<{ activities: Activity[] }>(tab === "activities" ? "/api/crm/activities" : null);
  const [modal, setModal] = useState<null | "lead" | "opp" | "activity" | { convert: Lead } | { opp: Opp }>(null);
  const canWrite = useCan("crm.write");
  const reload = () => { opps.reload(); leads.reload(); acts.reload(); };
  const all = opps.data?.opportunities ?? [];
  const open = all.filter((o) => OPEN.includes(o.stage as (typeof OPEN)[number]));
  const won = all.filter((o) => o.stage === "won"), lost = all.filter((o) => o.stage === "lost");

  return (
    <>
      <PageHeader title="Pipeline & leads" subtitle="Track leads, move deals through stages and log every touchpoint"
        actions={canWrite && <>
          <button className="btn-secondary" onClick={() => setModal("activity")}>Log activity</button>
          <button className="btn-secondary" onClick={() => setModal("lead")}>New lead</button>
          <button className="btn-primary" onClick={() => setModal("opp")}><Plus size={16} /> New opportunity</button>
        </>} />
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Open pipeline" value={money(open.reduce((s, o) => s + o.amount, 0))} hint={`${open.length} deals`} />
        <Stat label="Weighted forecast" value={money(open.reduce((s, o) => s + o.amount * o.probability, 0))} hint="Amount × win probability" />
        <Stat label="Won (120 days)" value={money(won.reduce((s, o) => s + o.amount, 0))} hint={won.length + lost.length ? `${pct(won.length / (won.length + lost.length))} win rate` : "—"} tone="ok" />
        <Stat label="Open leads" value={leads.data?.leads.filter((l) => !["converted", "disqualified"].includes(l.status)).length ?? "—"} hint={`${leads.data?.leads.filter((l) => l.status === "qualified").length ?? 0} qualified`} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "pipeline", label: "Pipeline" }, { id: "leads", label: "Leads" }, { id: "activities", label: "Activities" }]} />

      {tab === "pipeline" && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {OPEN.map((stage) => {
            const list = open.filter((o) => o.stage === stage);
            return (
              <div key={stage} className="rounded-xl border border-line bg-raised/40 p-2">
                <div className="flex items-baseline justify-between px-1.5 pb-2 pt-1">
                  <span className="text-sm font-semibold">{label(stage)}</span>
                  <span className="text-xs text-muted">{list.length} · {moneyShort(list.reduce((s, o) => s + o.amount, 0))}</span>
                </div>
                <div className="space-y-2">
                  {list.map((o) => (
                    <button key={o.id} onClick={() => setModal({ opp: o })} className="card block w-full p-3 text-left transition hover:border-accent/50">
                      <div className="text-sm font-medium">{o.name}</div>
                      <div className="text-xs text-muted">{o.customer}</div>
                      <div className="mt-2 flex items-center justify-between text-xs">
                        <span className="font-semibold tabular-nums">{money(o.amount)}</span>
                        <span className="text-muted">{pct(o.probability, false)}{o.expected_close && ` · ${date(o.expected_close)}`}</span>
                      </div>
                      {o.next_activity && <div className={clsx("mt-1 text-[11px]", new Date(o.next_activity) < new Date() ? "text-bad" : "text-muted")}>Next step {date(o.next_activity)}{new Date(o.next_activity) < new Date() && " (overdue)"}</div>}
                    </button>
                  ))}
                  {!list.length && <p className="px-1.5 py-4 text-center text-xs text-subtle">No deals</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {tab === "pipeline" && (won.length > 0 || lost.length > 0) && (
        <Card title="Recently closed" pad={false} className="mt-4">
          <Table rows={[...won, ...lost]} onRow={(o) => setModal({ opp: o })} columns={[
            { key: "name", label: "Deal" }, { key: "customer", label: "Customer" }, { key: "stage", label: "Outcome", render: (o) => <><Badge>{o.stage}</Badge>{o.lost_reason && <span className="ml-1.5 text-xs text-muted">{o.lost_reason}</span>}</> },
            { key: "amount", label: "Amount", align: "right", render: (o) => money(o.amount) },
          ]} />
        </Card>
      )}

      {tab === "leads" && (
        <Card pad={false}>
          <Table rows={leads.data?.leads} columns={[
            { key: "name", label: "Contact", render: (l) => <><div className="font-medium">{l.name}</div><div className="text-xs text-muted">{l.email}</div></> },
            { key: "organization", label: "Organization" },
            { key: "source", label: "Source", render: (l) => label(l.source) },
            { key: "estimated_value", label: "Est. value", align: "right", render: (l) => money(l.estimated_value) },
            { key: "status", label: "Status", render: (l) => canWrite && !["converted"].includes(l.status) ? (
              <select className="input w-36 py-1 text-xs" value={l.status} onChange={async (e) => { await api(`/api/crm/leads/${l.id}`, { method: "PATCH", json: { status: e.target.value } }); reload(); }}>
                {["new", "contacted", "qualified", "disqualified"].map((s) => <option key={s} value={s}>{label(s)}</option>)}
              </select>) : <Badge>{l.status}</Badge> },
            { key: "owner", label: "Owner", render: (l) => <span className="text-muted">{l.owner ?? "—"}</span> },
            { key: "actions", label: "", align: "right", render: (l) => canWrite && !["converted", "disqualified"].includes(l.status) ? <button className="btn-secondary px-2.5 py-1 text-xs" onClick={() => setModal({ convert: l })}>Convert</button> : null },
          ]} />
        </Card>
      )}

      {tab === "activities" && (
        <Card pad={false}>
          <Table rows={acts.data?.activities} columns={[
            { key: "done", label: "", render: (a) => a.done_at ? <Check size={15} className="text-ok" /> : canWrite ? <button className="h-4 w-4 rounded border border-line hover:border-accent" aria-label="Mark done" onClick={async () => { await api(`/api/crm/activities/${a.id}/done`, { method: "POST", json: {} }); reload(); }} /> : null },
            { key: "kind", label: "Type", render: (a) => <Badge tone="accent">{a.kind}</Badge> },
            { key: "subject", label: "Subject", render: (a) => <><div className={a.done_at ? "text-muted line-through" : ""}>{a.subject}</div>{a.notes && <div className="text-xs text-muted">{a.notes}</div>}</> },
            { key: "about", label: "About", render: (a) => <span className="text-muted">{a.opportunity ?? a.lead ?? a.customer ?? "—"}</span> },
            { key: "due_at", label: "Due", render: (a) => a.done_at ? <span className="text-muted">done {ago(a.done_at)}</span> : a.due_at ? <span className={new Date(a.due_at) < new Date() ? "text-bad" : ""}>{dateTime(a.due_at)}</span> : "—" },
            { key: "owner", label: "Owner", render: (a) => <span className="text-muted">{a.owner ?? "—"}</span> },
          ]} />
        </Card>
      )}

      {modal === "lead" && <LeadForm onClose={() => setModal(null)} onDone={reload} />}
      {modal === "opp" && <OppForm onClose={() => setModal(null)} onDone={reload} />}
      {modal === "activity" && <ActivityForm opps={open} onClose={() => setModal(null)} onDone={reload} />}
      {modal && typeof modal === "object" && "convert" in modal && <ConvertLead lead={modal.convert} onClose={() => setModal(null)} onDone={reload} />}
      {modal && typeof modal === "object" && "opp" in modal && <OppDetail opp={modal.opp} onClose={() => setModal(null)} onDone={reload} />}
    </>
  );
}

function LeadForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: "", organization: "", email: "", source: "website", estimatedValue: "" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open title="New lead" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/crm/leads", { method: "POST", json: { ...f, email: f.email || undefined, estimatedValue: Number(f.estimatedValue || 0) } }), () => { onDone(); onClose(); }); }}>
        <Field label="Contact name"><input className="input" value={f.name} onChange={set("name")} required autoFocus /></Field>
        <Field label="Organization"><input className="input" value={f.organization} onChange={set("organization")} /></Field>
        <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} /></Field>
        <Field label="Source"><select className="input" value={f.source} onChange={set("source")}>{["website", "referral", "event", "outbound", "partner", "other"].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></Field>
        <Field label="Estimated value"><input className="input" type="number" min={0} value={f.estimatedValue} onChange={set("estimatedValue")} /></Field>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function ConvertLead({ lead, onClose, onDone }: { lead: Lead; onClose: () => void; onDone: () => void }) {
  const [withOpp, setWithOpp] = useState(true), [name, setName] = useState(`${lead.organization || lead.name} deal`);
  const { busy, error, run } = useAction();
  return (
    <Modal open title={`Convert ${lead.name}`} onClose={onClose}>
      <form className="space-y-3 text-sm" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/crm/leads/${lead.id}/convert`, { method: "POST", json: withOpp ? { opportunityName: name } : {} }), () => { onDone(); onClose(); }); }}>
        <p>Creates the customer <b>{lead.organization || lead.name}</b>{lead.email && <> ({lead.email})</>}.</p>
        <label className="flex items-center gap-2"><input type="checkbox" checked={withOpp} onChange={(e) => setWithOpp(e.target.checked)} /> Also open an opportunity worth {money(lead.estimated_value)}</label>
        {withOpp && <Field label="Opportunity name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></Field>}
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Convert</button></div>
      </form>
    </Modal>
  );
}

function OppForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const customers = useApi<{ customers: { id: number; name: string }[] }>("/api/crm/customers").data?.customers ?? [];
  const [f, setF] = useState({ customerId: "", name: "", amount: "", expectedClose: "", stage: "prospecting" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open title="New opportunity" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/crm/opportunities", { method: "POST", json: { customerId: Number(f.customerId), name: f.name, amount: Number(f.amount), stage: f.stage, expectedClose: f.expectedClose || undefined } }), () => { onDone(); onClose(); }); }}>
        <div className="col-span-2"><Field label="Deal name"><input className="input" value={f.name} onChange={set("name")} required autoFocus /></Field></div>
        <Field label="Customer"><select className="input" value={f.customerId} onChange={set("customerId")} required><option value="">Choose…</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Amount"><input className="input" type="number" min={0} value={f.amount} onChange={set("amount")} required /></Field>
        <Field label="Stage"><select className="input" value={f.stage} onChange={set("stage")}>{OPEN.map((s) => <option key={s} value={s}>{label(s)}</option>)}</select></Field>
        <Field label="Expected close"><input className="input" type="date" value={f.expectedClose} onChange={set("expectedClose")} /></Field>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function OppDetail({ opp, onClose, onDone }: { opp: Opp; onClose: () => void; onDone: () => void }) {
  const canWrite = useCan("crm.write");
  const [lostReason, setLostReason] = useState("");
  const { busy, error, run } = useAction();
  const closed = opp.stage === "won" || opp.stage === "lost";
  const move = (stage: string) => run(() => api(`/api/crm/opportunities/${opp.id}/stage`, { method: "POST", json: { stage, lostReason: stage === "lost" ? lostReason : undefined } }), () => { onDone(); onClose(); });
  return (
    <Modal open title={opp.name} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <div><div className="label">Customer</div>{opp.customer}</div>
          <div><div className="label">Amount</div><span className="font-semibold">{money(opp.amount)}</span> · {pct(opp.probability, false)}</div>
          <div><div className="label">Stage</div><Badge>{opp.stage}</Badge></div>
          <div><div className="label">Expected close</div>{date(opp.expected_close)}</div>
        </div>
        {canWrite && !closed && (
          <div className="space-y-3 border-t border-line pt-4">
            <div className="label">Move to</div>
            <div className="flex flex-wrap gap-2">{OPEN.filter((s) => s !== opp.stage).map((s) => <button key={s} className="btn-secondary px-2.5 py-1 text-xs" disabled={busy} onClick={() => move(s)}>{label(s)}</button>)}
              <button className="btn-ok px-2.5 py-1 text-xs" disabled={busy} onClick={() => move("won")}>Won</button></div>
            <div className="flex gap-2"><input className="input" placeholder="Reason it was lost" value={lostReason} onChange={(e) => setLostReason(e.target.value)} /><button className="btn-danger shrink-0 px-2.5 py-1 text-xs" disabled={busy || !lostReason} onClick={() => move("lost")}>Mark lost</button></div>
            <p className="text-xs text-muted">Tip: create a quotation for this deal under Quotations. Accepting it moves the deal to negotiation; converting it to an invoice marks it won.</p>
          </div>
        )}
        <ErrorNote error={error} />
      </div>
    </Modal>
  );
}

function ActivityForm({ opps, onClose, onDone }: { opps: Opp[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ kind: "call", subject: "", notes: "", opportunityId: "", dueAt: "", done: false });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open title="Log activity" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/crm/activities", { method: "POST", json: { kind: f.kind, subject: f.subject, notes: f.notes, done: f.done, opportunityId: f.opportunityId ? Number(f.opportunityId) : undefined, dueAt: f.dueAt ? new Date(f.dueAt).toISOString() : undefined } }), () => { onDone(); onClose(); }); }}>
        <Field label="Type"><select className="input" value={f.kind} onChange={set("kind")}>{["call", "email", "meeting", "note", "task"].map((k) => <option key={k} value={k}>{label(k)}</option>)}</select></Field>
        <Field label="Deal"><select className="input" value={f.opportunityId} onChange={set("opportunityId")}><option value="">—</option>{opps.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.customer}</option>)}</select></Field>
        <div className="col-span-2"><Field label="Subject"><input className="input" value={f.subject} onChange={set("subject")} required autoFocus /></Field></div>
        <div className="col-span-2"><Field label="Notes"><textarea className="input min-h-20" value={f.notes} onChange={set("notes")} /></Field></div>
        <Field label="Due"><input className="input" type="datetime-local" value={f.dueAt} onChange={set("dueAt")} disabled={f.done} /></Field>
        <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={f.done} onChange={(e) => setF({ ...f, done: e.target.checked })} /> Already done</label>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}
