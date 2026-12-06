"use client";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money, num } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, ErrorNote, Field, Modal, PageHeader, Stat, useAction } from "@/components/ui";
import { BudgetBar, type ProjectRow } from "@/components/projects";

export default function ProjectsPage() {
  const { data, reload } = useApi<{ projects: ProjectRow[] }>("/api/projects");
  const [creating, setCreating] = useState(false);
  const canManage = useCan("projects.manage");
  const rows = data?.projects ?? [];
  const active = rows.filter((p) => p.status === "active");
  return (
    <>
      <PageHeader title="Projects" subtitle="Tasks with dependencies, time tracking, budgets vs actuals, and billing logged time"
        actions={canManage && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> New project</button>} />
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Active projects" value={active.length} hint={`${rows.filter((p) => p.status === "planning").length} in planning`} />
        <Stat label="Hours logged" value={num(rows.reduce((s, p) => s + p.hours, 0))} hint="All projects" />
        <Stat label="Ready to bill" value={money(rows.reduce((s, p) => s + p.unbilled_amount, 0))} hint={`${num(rows.reduce((s, p) => s + p.unbilled_hours, 0))} billable hours`} tone="ok" />
        <Stat label="Overdue tasks" value={rows.reduce((s, p) => s + p.tasks_overdue, 0)} tone={rows.some((p) => p.tasks_overdue) ? "warn" : undefined} hint="Open past their due date" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((p) => {
          const spent = (p.labor_cost ?? 0) + p.expense_cost;
          return (
            <Link key={p.id} href={`/projects/${p.id}`} className="card card-pad block transition hover:border-accent/50">
              <div className="flex items-start justify-between gap-2">
                <div><div className="mono text-xs text-muted">{p.code}</div><div className="font-semibold">{p.name}</div><div className="text-xs text-muted">{p.customer ?? "Internal"}{p.manager && ` · ${p.manager}`}</div></div>
                <Badge>{p.status}</Badge>
              </div>
              <div className="mt-4"><BudgetBar spent={spent} budget={p.budget} /></div>
              <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                <div><div className="text-muted">Tasks</div><div className="font-medium">{p.tasks_done}/{p.tasks}{p.tasks_overdue > 0 && <span className="text-bad"> · {p.tasks_overdue} late</span>}</div></div>
                <div><div className="text-muted">Hours</div><div className="font-medium">{num(p.hours)}</div></div>
                <div><div className="text-muted">Billed</div><div className="font-medium">{money(p.billed)}</div></div>
              </div>
              {p.end_date && <div className="mt-2 text-[11px] text-muted">{date(p.start_date)} – {date(p.end_date)}</div>}
            </Link>
          );
        })}
      </div>
      {creating && <NewProject onClose={() => setCreating(false)} onDone={reload} />}
    </>
  );
}

function NewProject({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const customers = useApi<{ customers: { id: number; name: string }[] }>("/api/crm/customers").data?.customers ?? [];
  const [f, setF] = useState({ code: "", name: "", customerId: "", billableRate: "", startDate: "", endDate: "", labor: "", materials: "", expenses: "" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const n = (v: string) => (v ? Number(v) : undefined);
  return (
    <Modal open title="New project" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/projects", { method: "POST", json: { code: f.code, name: f.name, customerId: n(f.customerId), billableRate: n(f.billableRate) ?? 0, startDate: f.startDate || undefined, endDate: f.endDate || undefined, status: "active", budgets: { labor: n(f.labor), materials: n(f.materials), expenses: n(f.expenses) } } }), () => { onDone(); onClose(); }); }}>
        <Field label="Code"><input className="input mono uppercase" value={f.code} onChange={set("code")} required maxLength={20} placeholder="ACME-ERP" /></Field>
        <Field label="Name"><input className="input" value={f.name} onChange={set("name")} required /></Field>
        <Field label="Customer"><select className="input" value={f.customerId} onChange={set("customerId")}><option value="">Internal project</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Billable rate (per hour)"><input className="input" type="number" min={0} value={f.billableRate} onChange={set("billableRate")} /></Field>
        <Field label="Start"><input className="input" type="date" value={f.startDate} onChange={set("startDate")} /></Field>
        <Field label="End"><input className="input" type="date" value={f.endDate} onChange={set("endDate")} /></Field>
        <div className="col-span-2 label mt-1">Budget</div>
        <div className="col-span-2 grid grid-cols-3 gap-3">
          <Field label="Labor"><input className="input" type="number" min={0} value={f.labor} onChange={set("labor")} /></Field>
          <Field label="Materials"><input className="input" type="number" min={0} value={f.materials} onChange={set("materials")} /></Field>
          <Field label="Expenses"><input className="input" type="number" min={0} value={f.expenses} onChange={set("expenses")} /></Field>
        </div>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}
