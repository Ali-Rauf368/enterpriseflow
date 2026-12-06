"use client";
import clsx from "clsx";
import { ArrowLeft, Link2, Plus } from "lucide-react";
import Link from "next/link";
import { use, useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, label, money, num, today } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Stat, Table, Tabs, useAction } from "@/components/ui";
import { BudgetBar } from "@/components/projects";

interface Task { id: number; title: string; status: string; priority: string; assignee: string | null; assignee_id: number | null; estimate_hours: number | null; logged_hours: number; due_date: string | null; depends_on: number[]; waiting: boolean }
interface Time { id: number; work_date: string; employee: string; task: string | null; hours: number; billable: boolean; note: string; invoice_id: number | null }
const COLUMNS = ["todo", "in_progress", "blocked", "done"] as const;
const PRIORITY: Record<string, string> = { urgent: "text-bad", high: "text-warn", medium: "text-muted", low: "text-subtle" };

export default function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data: p, reload, error } = useApi(`/api/projects/${id}`);
  const employees = useApi<{ employees: { id: number; name: string; status: string }[] }>("/api/hr/employees").data?.employees ?? [];
  const [tab, setTab] = useState<"board" | "time" | "budget">("board");
  const [modal, setModal] = useState<null | "task" | "time" | "bill" | { task: Task }>(null);
  const canWrite = useCan("projects.write"), canManage = useCan("projects.manage");
  if (error) return <p className="text-bad">{error}</p>;
  if (!p) return <p className="text-sm text-muted">Loading…</p>;
  const tasks: Task[] = p.tasks;
  const titleOf = (tid: number) => tasks.find((t) => t.id === tid)?.title ?? `#${tid}`;
  const spent = (p.labor_cost ?? 0) + p.expense_cost;

  return (
    <>
      <Link href="/projects" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-fg"><ArrowLeft size={14} /> Projects</Link>
      <PageHeader title={`${p.code} · ${p.name}`} subtitle={`${p.customer ?? "Internal"} · ${date(p.start_date)} – ${date(p.end_date)} · ${p.billable_rate ? `${money(p.billable_rate)}/h` : "not billable"}`}
        actions={<>
          {canManage && <select className="input w-36" value={p.status} aria-label="Project status" onChange={async (e) => { await api(`/api/projects/${id}`, { method: "PATCH", json: { status: e.target.value } }); reload(); }}>
            {["planning", "active", "on_hold", "completed", "cancelled"].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>}
          {canWrite && <button className="btn-secondary" onClick={() => setModal("time")}>Log time</button>}
          {canWrite && <button className="btn-primary" onClick={() => setModal("task")}><Plus size={16} /> Task</button>}
        </>} />
      <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Progress" value={`${p.tasks_done}/${p.tasks} tasks`} hint={p.tasks_overdue ? `${p.tasks_overdue} overdue` : "Nothing overdue"} tone={p.tasks_overdue ? "warn" : "ok"} />
        <Stat label="Hours logged" value={num(p.hours)} hint={`${num(p.unbilled_hours)} billable h not yet invoiced`} />
        <Stat label="Billed" value={money(p.billed)} hint={p.unbilled_amount ? `${money(p.unbilled_amount)} ready to bill` : "Up to date"} tone={p.unbilled_amount ? "ok" : undefined} />
        <div className="card card-pad"><div className="text-xs font-medium uppercase tracking-wide text-muted">Budget</div><div className="mt-3"><BudgetBar spent={spent} budget={p.budget} /></div></div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "board", label: "Task board" }, { id: "time", label: "Time" }, { id: "budget", label: "Budget vs actual" }]} />

      {tab === "board" && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {COLUMNS.map((col) => (
            <div key={col} className="rounded-xl border border-line bg-raised/40 p-2">
              <div className="flex justify-between px-1.5 pb-2 pt-1 text-sm font-semibold"><span>{label(col)}</span><span className="text-xs font-normal text-muted">{tasks.filter((t) => t.status === col).length}</span></div>
              <div className="space-y-2">
                {tasks.filter((t) => t.status === col).map((t) => (
                  <button key={t.id} onClick={() => setModal({ task: t })} className={clsx("card block w-full p-3 text-left transition hover:border-accent/50", t.waiting && t.status !== "done" && "border-dashed")}>
                    <div className="text-sm font-medium">{t.title}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] text-muted">
                      <span className={PRIORITY[t.priority]}>{t.priority}</span>
                      {t.assignee && <span>{t.assignee}</span>}
                      {t.due_date && <span className={t.status !== "done" && t.due_date < today() ? "text-bad" : ""}>due {date(t.due_date)}</span>}
                    </div>
                    <div className="mt-1 text-[11px] text-muted">{num(t.logged_hours)}{t.estimate_hours ? ` / ${num(t.estimate_hours)}` : ""} h</div>
                    {t.depends_on.length > 0 && t.status !== "done" && <div className={clsx("mt-1 flex items-center gap-1 text-[11px]", t.waiting ? "text-warn" : "text-subtle")}><Link2 size={11} /> {t.waiting ? "Waiting on" : "After"} {t.depends_on.map(titleOf).join(", ")}</div>}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {tab === "time" && (
        <Card pad={false} title="Time entries" actions={canManage && p.unbilled_amount > 0 && <button className="btn-primary px-2.5 py-1 text-xs" onClick={() => setModal("bill")}>Bill {money(p.unbilled_amount)}</button>}>
          <Table rows={p.time as Time[]} columns={[
            { key: "work_date", label: "Date", render: (t) => date(t.work_date) },
            { key: "employee", label: "Who" },
            { key: "task", label: "Task", render: (t) => t.task ?? "—" },
            { key: "note", label: "Note", render: (t) => <span className="text-muted">{t.note}</span> },
            { key: "billable", label: "Billing", render: (t) => t.invoice_id ? <Badge tone="ok">invoiced</Badge> : t.billable ? <Badge tone="info">billable</Badge> : <Badge tone="subtle">internal</Badge> },
            { key: "hours", label: "Hours", align: "right", render: (t) => num(t.hours) },
          ]} />
        </Card>
      )}
      {tab === "budget" && (
        <Card title="Budget vs actual">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted"><th className="py-2 font-medium">Category</th><th className="py-2 text-right font-medium">Budget</th><th className="py-2 text-right font-medium">Actual</th><th className="py-2 text-right font-medium">Remaining</th></tr></thead>
            <tbody>
              {[["labor", p.labor_cost], ["expenses", p.expense_cost], ["materials", 0], ["other", 0]].map(([cat, actual]) => {
                const budget = Number(p.budget_by_category?.[cat as string] ?? 0);
                if (!budget && !actual) return null;
                return <tr key={cat as string} className="border-b border-line/60"><td className="py-2 capitalize">{cat}</td><td className="py-2 text-right tabular-nums">{money(budget)}</td><td className="py-2 text-right tabular-nums">{actual == null ? "—" : money(actual as number)}</td><td className={clsx("py-2 text-right tabular-nums", budget - Number(actual ?? 0) < 0 && "text-bad")}>{money(budget - Number(actual ?? 0))}</td></tr>;
              })}
              <tr className="font-semibold"><td className="py-2">Total</td><td className="py-2 text-right tabular-nums">{money(p.budget)}</td><td className="py-2 text-right tabular-nums">{money(spent)}</td><td className="py-2 text-right tabular-nums">{money(p.budget - spent)}</td></tr>
            </tbody>
          </table>
          <p className="mt-3 text-xs text-muted">Labor is costed at each person&apos;s salary ÷ 2,080 hours. Expenses are approved expenses tagged with this project. Revenue billed so far: {money(p.billed)}.</p>
        </Card>
      )}

      {modal === "task" && <TaskForm projectId={id} tasks={tasks} employees={employees} onClose={() => setModal(null)} onDone={reload} />}
      {modal === "time" && <TimeForm projectId={id} tasks={tasks} employees={employees} onClose={() => setModal(null)} onDone={reload} />}
      {modal === "bill" && <BillForm projectId={id} amount={p.unbilled_amount} hours={p.unbilled_hours} onClose={() => setModal(null)} onDone={reload} />}
      {modal && typeof modal === "object" && <TaskDetail task={modal.task} tasks={tasks} employees={employees} onClose={() => setModal(null)} onDone={reload} />}
    </>
  );
}

type Emp = { id: number; name: string; status: string };
function TaskForm({ projectId, tasks, employees, onClose, onDone }: { projectId: string; tasks: Task[]; employees: Emp[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: "", priority: "medium", assigneeId: "", estimateHours: "", dueDate: "", dependsOn: [] as string[] });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open title="New task" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/projects/${projectId}/tasks`, { method: "POST", json: { title: f.title, priority: f.priority, assigneeId: f.assigneeId ? Number(f.assigneeId) : undefined, estimateHours: f.estimateHours ? Number(f.estimateHours) : undefined, dueDate: f.dueDate || undefined, dependsOn: f.dependsOn.map(Number) } }), () => { onDone(); onClose(); }); }}>
        <div className="col-span-2"><Field label="Title"><input className="input" value={f.title} onChange={set("title")} required autoFocus /></Field></div>
        <Field label="Assignee"><select className="input" value={f.assigneeId} onChange={set("assigneeId")}><option value="">—</option>{employees.filter((e) => e.status !== "terminated").map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
        <Field label="Priority"><select className="input" value={f.priority} onChange={set("priority")}>{["low", "medium", "high", "urgent"].map((p) => <option key={p} value={p}>{label(p)}</option>)}</select></Field>
        <Field label="Estimate (hours)"><input className="input" type="number" min={0} value={f.estimateHours} onChange={set("estimateHours")} /></Field>
        <Field label="Due"><input className="input" type="date" value={f.dueDate} onChange={set("dueDate")} /></Field>
        <div className="col-span-2"><Field label="Can't start until these are done"><select multiple className="input h-24" value={f.dependsOn} onChange={(e) => setF({ ...f, dependsOn: [...e.target.selectedOptions].map((o) => o.value) })}>{tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Field></div>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function TaskDetail({ task, tasks, employees, onClose, onDone }: { task: Task; tasks: Task[]; employees: Emp[]; onClose: () => void; onDone: () => void }) {
  const canWrite = useCan("projects.write");
  const [dep, setDep] = useState("");
  const { busy, error, run } = useAction();
  const update = (json: object) => run(() => api(`/api/projects/tasks/${task.id}`, { method: "PATCH", json }), () => { onDone(); onClose(); });
  return (
    <Modal open title={task.title} onClose={onClose}>
      <div className="space-y-4 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Status"><select className="input" disabled={!canWrite || busy} value={task.status} onChange={(e) => update({ status: e.target.value })}>{COLUMNS.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></Field>
          <Field label="Assignee"><select className="input" disabled={!canWrite || busy} value={task.assignee_id ?? ""} onChange={(e) => update({ assigneeId: e.target.value ? Number(e.target.value) : null })}><option value="">—</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
        </div>
        <div>
          <div className="label">Depends on</div>
          {task.depends_on.length ? task.depends_on.map((d) => { const t = tasks.find((x) => x.id === d); return (
            <div key={d} className="flex items-center justify-between border-b border-line/60 py-1">
              <span>{t?.title} <Badge>{t?.status ?? "?"}</Badge></span>
              {canWrite && <button className="text-xs text-muted hover:text-bad" onClick={() => run(() => api(`/api/projects/tasks/${task.id}/dependencies/${d}`, { method: "DELETE" }), () => { onDone(); onClose(); })}>Remove</button>}
            </div>); }) : <p className="text-muted">Nothing. This task can start any time.</p>}
          {canWrite && (
            <div className="mt-2 flex gap-2">
              <select className="input" value={dep} onChange={(e) => setDep(e.target.value)}><option value="">Add a prerequisite…</option>{tasks.filter((t) => t.id !== task.id && !task.depends_on.includes(t.id)).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select>
              <button className="btn-secondary shrink-0" disabled={!dep || busy} onClick={() => run(() => api(`/api/projects/tasks/${task.id}/dependencies`, { method: "POST", json: { dependsOn: Number(dep) } }), () => { onDone(); onClose(); })}>Add</button>
            </div>
          )}
        </div>
        <ErrorNote error={error} />
      </div>
    </Modal>
  );
}

function TimeForm({ projectId, tasks, employees, onClose, onDone }: { projectId: string; tasks: Task[]; employees: Emp[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ employeeId: "", taskId: "", workDate: today(), hours: "", billable: true, note: "" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open title="Log time" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api(`/api/projects/${projectId}/time`, { method: "POST", json: { employeeId: Number(f.employeeId), taskId: f.taskId ? Number(f.taskId) : undefined, workDate: f.workDate, hours: Number(f.hours), billable: f.billable, note: f.note } }), () => { onDone(); onClose(); }); }}>
        <Field label="Who"><select className="input" value={f.employeeId} onChange={set("employeeId")} required><option value="">Choose…</option>{employees.filter((e) => e.status !== "terminated").map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
        <Field label="Task"><select className="input" value={f.taskId} onChange={set("taskId")}><option value="">General</option>{tasks.filter((t) => t.status !== "done").map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select></Field>
        <Field label="Date"><input className="input" type="date" value={f.workDate} onChange={set("workDate")} required /></Field>
        <Field label="Hours"><input className="input" type="number" min={0.25} max={24} step={0.25} value={f.hours} onChange={set("hours")} required /></Field>
        <div className="col-span-2"><Field label="Note"><input className="input" value={f.note} onChange={set("note")} /></Field></div>
        <label className="col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.billable} onChange={(e) => setF({ ...f, billable: e.target.checked })} /> Billable to the customer</label>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Log</button></div>
      </form>
    </Modal>
  );
}

function BillForm({ projectId, amount, hours, onClose, onDone }: { projectId: string; amount: number; hours: number; onClose: () => void; onDone: () => void }) {
  const [upTo, setUpTo] = useState(today());
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  return (
    <Modal open title="Bill logged time" onClose={onClose}>
      {done ? <><p className="text-sm">{done}</p><div className="mt-4 flex justify-end"><button className="btn-primary" onClick={onClose}>Done</button></div></> : (
        <form className="space-y-3 text-sm" onSubmit={(e) => { e.preventDefault(); run(async () => { const r = await api<{ number: string; total: number }>(`/api/projects/${projectId}/bill`, { method: "POST", json: { upTo } }); setDone(`Issued ${r.number} for ${money(r.total, true)} (including tax).`); }, onDone); }}>
          <p>Creates one invoice for all billable, uninvoiced time up to the date below: currently {num(hours)} h, {money(amount)} before tax. Each task becomes a line.</p>
          <Field label="Include time up to"><input className="input" type="date" value={upTo} onChange={(e) => setUpTo(e.target.value)} /></Field>
          <ErrorNote error={error} />
          <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create invoice</button></div>
        </form>
      )}
    </Modal>
  );
}
