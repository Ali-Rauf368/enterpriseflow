"use client";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { ago, label, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, PageHeader, Table, Tabs, useAction } from "@/components/ui";

interface History { step: number; name: string; by: string; decision: string; comment?: string; at: string }
interface Item { id: number; entity_type: string; entity_id: number; title: string; amount: number; status: string; current_step: number; steps: number; step_name: string | null; step_role: string | null; workflow: string | null; requester: string; history: History[]; created_at: string }

export default function ApprovalsPage() {
  const canDecide = useCan("approvals.decide"), canAudit = useCan("audit.read");
  const [tab, setTab] = useState<"mine" | "requested" | "all">(canDecide ? "mine" : "requested");
  const { data, reload } = useApi<{ approvals: Item[] }>(`/api/approvals?scope=${tab}`);
  return (
    <>
      <PageHeader title="Approvals" subtitle="Purchase orders, expenses and leave follow each company's approval workflows. You can't approve your own requests, or more than one step of the same request." />
      <Tabs value={tab} onChange={setTab} tabs={[...(canDecide ? [{ id: "mine" as const, label: "Waiting for me" }] : []), { id: "requested", label: "My requests" }, ...(canAudit ? [{ id: "all" as const, label: "All" }] : [])]} />
      {tab === "mine" ? (
        <div className="space-y-3">
          {data && !data.approvals.length && <Card><p className="text-sm text-muted">Nothing is waiting for you.</p></Card>}
          {data?.approvals.map((a) => <Decision key={a.id} item={a} onDone={reload} />)}
        </div>
      ) : (
        <Card pad={false}>
          <Table rows={data?.approvals} columns={[
            { key: "title", label: "Request", render: (a) => <><div>{a.title}</div><div className="text-xs text-muted">{label(a.entity_type)} · {a.requester} · {ago(a.created_at)}</div></> },
            { key: "workflow", label: "Workflow", render: (a) => <span className="text-muted">{a.workflow ?? "None needed"}</span> },
            { key: "status", label: "Status", render: (a) => <><Badge>{a.status}</Badge>{a.status === "pending" && <div className="mt-0.5 text-[11px] text-muted">Step {a.current_step}/{a.steps}: {a.step_name} ({a.step_role})</div>}</> },
            { key: "history", label: "Decisions", render: (a) => <Trail h={a.history} /> },
          ]} />
        </Card>
      )}
    </>
  );
}

function Trail({ h }: { h: History[] }) {
  return <div className="space-y-0.5 text-xs">{h.map((x, i) => <div key={i} className={x.decision === "rejected" ? "text-bad" : "text-muted"}>{x.decision === "auto" ? "Approved automatically" : `${x.name}: ${x.decision} by ${x.by}`}{x.comment && ` (“${x.comment}”)`}</div>)}</div>;
}

function Decision({ item, onDone }: { item: Item; onDone: () => void }) {
  const [comment, setComment] = useState("");
  const { busy, error, run } = useAction();
  const decide = (approve: boolean) => run(() => api(`/api/approvals/${item.id}/decision`, { method: "POST", json: { approve, comment } }), onDone);
  return (
    <div className="card card-pad">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2"><Badge tone="accent">{label(item.entity_type)}</Badge><span className="font-medium">{item.title}</span></div>
          <div className="mt-1 text-xs text-muted">Requested by {item.requester} {ago(item.created_at)} · {item.workflow} · step {item.current_step} of {item.steps}: <b>{item.step_name}</b></div>
          {item.history.length > 0 && <div className="mt-2"><Trail h={item.history} /></div>}
        </div>
        {item.entity_type !== "leave_request" && <div className="text-lg font-semibold tabular-nums">{money(item.amount, true)}</div>}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <input className="input flex-1" placeholder="Comment (optional; shared with the requester)" value={comment} onChange={(e) => setComment(e.target.value)} />
        <button className="btn-ok" disabled={busy} onClick={() => decide(true)}><Check size={15} /> Approve</button>
        <button className="btn-danger" disabled={busy} onClick={() => decide(false)}><X size={15} /> Reject</button>
      </div>
      <div className="mt-2"><ErrorNote error={error} /></div>
    </div>
  );
}
