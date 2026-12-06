"use client";
import { Play, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { ago, dateTime, label, money } from "@/lib/format";
import { useCan, useUser } from "@/lib/session";
import { ActionButton, Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, Tabs, useAction } from "@/components/ui";

type Tab = "members" | "roles" | "workflows" | "jobs" | "audit" | "companies";
interface Member { id: number; email: string; name: string; role: string; role_name: string; last_seen: string | null; active_sessions: number }
interface Role { id: number; key: string; name: string; description: string; builtin: boolean; permissions: string[]; members: number }
interface Perm { code: string; module: string; description: string }

export default function AdminPage() {
  const can = { users: useCan("admin.users"), roles: useCan("admin.roles"), workflows: useCan("approvals.decide"), jobs: useCan("admin.jobs"), audit: useCan("audit.read") };
  const [tab, setTab] = useState<Tab>(can.users ? "members" : "workflows");
  const tabs = [...(can.users ? [{ id: "members", label: "Members" }, { id: "roles", label: "Roles & permissions" }] : []), ...(can.workflows ? [{ id: "workflows", label: "Approval workflows" }] : []),
    ...(can.jobs ? [{ id: "jobs", label: "Background jobs" }] : []), ...(can.audit ? [{ id: "audit", label: "Audit log" }] : []), ...(can.users ? [{ id: "companies", label: "Companies" }] : [])] as { id: Tab; label: string }[];
  return (
    <>
      <PageHeader title="Administration" subtitle={`${useUser()?.companyName}: people, access, workflows and system activity`} />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      {tab === "members" && <Members />}
      {tab === "roles" && <Roles editable={can.roles} />}
      {tab === "workflows" && <Workflows />}
      {tab === "jobs" && <Jobs />}
      {tab === "audit" && <Audit />}
      {tab === "companies" && <Companies />}
    </>
  );
}

function Members() {
  const { data, reload } = useApi<{ members: Member[] }>("/api/admin/members");
  const roles = useApi<{ roles: Role[] }>("/api/admin/roles").data?.roles ?? [];
  const me = useUser();
  const [adding, setAdding] = useState(false);
  return (
    <Card pad={false} title="Members of this company" actions={<button className="btn-primary px-2.5 py-1 text-xs" onClick={() => setAdding(true)}><Plus size={14} /> Add member</button>}>
      <Table rows={data?.members} columns={[
        { key: "name", label: "Person", render: (m) => <><div className="font-medium">{m.name}</div><div className="text-xs text-muted">{m.email}</div></> },
        { key: "role", label: "Role", render: (m) => (
          <select className="input w-44 py-1 text-xs" value={m.role} disabled={m.email === me?.email} onChange={async (e) => {
            try { await api(`/api/admin/members/${m.id}`, { method: "PATCH", json: { role: e.target.value } }); } catch (err) { alert((err as Error).message); }
            reload();
          }}>{roles.map((r) => <option key={r.id} value={r.key}>{r.name}</option>)}</select>) },
        { key: "last_seen", label: "Last active", render: (m) => <span className="text-muted">{m.last_seen ? ago(m.last_seen) : "never"}</span> },
        { key: "active_sessions", label: "Sessions", align: "right" },
        { key: "actions", label: "", align: "right", render: (m) => m.email === me?.email ? <span className="text-xs text-muted">you</span> : (
          <div className="flex justify-end gap-1.5">
            {m.active_sessions > 0 && <ActionButton path={`/api/admin/members/${m.id}/revoke-sessions`} label="Sign out" variant="btn-ghost" onDone={reload} confirm={`Sign ${m.name} out of all sessions in this company?`} />}
            <button className="btn-ghost px-2.5 py-1 text-xs text-bad" onClick={async () => { if (!confirm(`Remove ${m.name} from this company?`)) return; try { await api(`/api/admin/members/${m.id}`, { method: "DELETE" }); } catch (e) { alert((e as Error).message); } reload(); }}>Remove</button>
          </div>) },
      ]} />
      {adding && <AddMember roles={roles} onClose={() => setAdding(false)} onDone={reload} />}
    </Card>
  );
}

function AddMember({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ email: "", name: "", role: "staff" });
  const [temp, setTemp] = useState<string | null | undefined>(undefined);
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  if (temp !== undefined) return (
    <Modal open title="Member added" onClose={onClose}>
      {temp ? <div className="space-y-2 text-sm"><p>A new account was created. Share this one-time password securely; it won't be shown again:</p><p className="mono rounded-lg bg-raised p-3 text-base">{temp}</p></div> : <p className="text-sm">They already had an account and can switch to this company right away.</p>}
      <div className="mt-4 flex justify-end"><button className="btn-primary" onClick={onClose}>Done</button></div>
    </Modal>
  );
  return (
    <Modal open title="Add member" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(async () => { const r = await api<{ tempPassword?: string }>("/api/admin/members", { method: "POST", json: f }); setTemp(r.tempPassword ?? null); }, onDone); }}>
        <Field label="Name"><input className="input" value={f.name} onChange={set("name")} required autoFocus /></Field>
        <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} required /></Field>
        <Field label="Role"><select className="input" value={f.role} onChange={set("role")}>{roles.map((r) => <option key={r.id} value={r.key}>{r.name}</option>)}</select></Field>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Add</button></div>
      </form>
    </Modal>
  );
}

function Roles({ editable }: { editable: boolean }) {
  const { data, reload } = useApi<{ roles: Role[] }>("/api/admin/roles");
  const perms = useApi<{ permissions: Perm[] }>(editable ? "/api/admin/permissions" : null).data?.permissions;
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const roles = data?.roles ?? [];
  const all = perms ?? [...new Set(roles.flatMap((r) => r.permissions))].sort().map((code) => ({ code, module: code.split(".")[0], description: "" }));
  return (
    <Card pad={false} title="Permission matrix" actions={editable && <button className="btn-primary px-2.5 py-1 text-xs" onClick={() => setEditing("new")}><Plus size={14} /> Custom role</button>}>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr className="border-b border-line"><th className="px-4 py-2.5 text-left font-medium text-muted">Permission</th>
            {roles.map((r) => <th key={r.id} className="px-2 py-2.5 text-center font-medium"><button disabled={!editable || r.builtin} onClick={() => setEditing(r)} className={!r.builtin && editable ? "text-accent hover:underline" : ""} title={r.description}>{r.name}</button><div className="font-normal text-muted">{r.builtin ? "built-in" : "custom"} · {r.members}</div></th>)}</tr></thead>
          <tbody>
            {all.map((p) => (
              <tr key={p.code} className="table-row">
                <td className="px-4 py-1.5"><span className="mono">{p.code}</span>{p.description && <div className="text-muted">{p.description}</div>}</td>
                {roles.map((r) => <td key={r.id} className="px-2 py-1.5 text-center">{r.permissions.includes(p.code) ? <span className="text-ok">●</span> : <span className="text-subtle">·</span>}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && perms && <RoleForm role={editing === "new" ? null : editing} perms={perms} onClose={() => setEditing(null)} onDone={reload} />}
    </Card>
  );
}

function RoleForm({ role, perms, onClose, onDone }: { role: Role | null; perms: Perm[]; onClose: () => void; onDone: () => void }) {
  const [key, setKey] = useState(role?.key ?? ""), [name, setName] = useState(role?.name ?? ""), [description, setDescription] = useState(role?.description ?? "");
  const [chosen, setChosen] = useState(new Set(role?.permissions ?? []));
  const { busy, error, run } = useAction();
  const modules = [...new Set(perms.map((p) => p.module))];
  const toggle = (c: string) => { const n = new Set(chosen); if (n.has(c)) n.delete(c); else n.add(c); setChosen(n); };
  return (
    <Modal open title={role ? `Edit ${role.name}` : "New custom role"} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => api(role ? `/api/admin/roles/${role.id}` : "/api/admin/roles", { method: role ? "PUT" : "POST", json: { ...(role ? {} : { key }), name, description, permissions: [...chosen] } }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Key"><input className="input mono" value={key} onChange={(e) => setKey(e.target.value)} required disabled={Boolean(role)} pattern="[a-z][a-z0-9_]{1,30}" placeholder="sales_rep" /></Field>
          <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
          <Field label="Description"><input className="input" value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {modules.map((m) => (
            <fieldset key={m}><legend className="label capitalize">{m}</legend>
              {perms.filter((p) => p.module === m).map((p) => <label key={p.code} className="flex items-start gap-2 py-0.5 text-sm"><input type="checkbox" className="mt-1" checked={chosen.has(p.code)} onChange={() => toggle(p.code)} /><span><span className="mono text-xs">{p.code}</span><br /><span className="text-xs text-muted">{p.description}</span></span></label>)}
            </fieldset>
          ))}
        </div>
        <ErrorNote error={error} />
        <div className="flex justify-between gap-2">
          {role ? <button type="button" className="btn-ghost text-bad" onClick={() => run(() => api(`/api/admin/roles/${role.id}`, { method: "DELETE" }), () => { onDone(); onClose(); })}><Trash2 size={14} /> Delete role</button> : <span />}
          <div className="flex gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
        </div>
      </form>
    </Modal>
  );
}

interface Workflow { id: number; entity_type: string; name: string; min_amount: number; active: boolean; steps: { step_order: number; name: string; role_key: string }[] }
function Workflows() {
  const { data, reload } = useApi<{ workflows: Workflow[] }>("/api/admin/workflows");
  const roles = useApi<{ roles: Role[] }>("/api/admin/roles").data?.roles ?? [];
  const canEdit = useCan("admin.workflows");
  const [editing, setEditing] = useState<Workflow | "new" | null>(null);
  return (
    <Card pad={false} title="Approval workflows" actions={canEdit && <button className="btn-primary px-2.5 py-1 text-xs" onClick={() => setEditing("new")}><Plus size={14} /> Workflow</button>}>
      <Table rows={data?.workflows} onRow={canEdit ? setEditing : undefined} columns={[
        { key: "entity_type", label: "Applies to", render: (w) => <Badge tone="accent">{label(w.entity_type)}</Badge> },
        { key: "name", label: "Workflow" },
        { key: "min_amount", label: "From amount", align: "right", render: (w) => w.entity_type === "leave_request" ? `${w.min_amount} days` : money(w.min_amount) },
        { key: "steps", label: "Steps", render: (w) => <div className="text-xs">{w.steps.map((s) => `${s.step_order}. ${s.name} (${s.role_key})`).join(" → ")}</div> },
        { key: "active", label: "", render: (w) => <Badge tone={w.active ? "ok" : "subtle"}>{w.active ? "active" : "off"}</Badge> },
      ]} />
      <p className="border-t border-line px-4 py-2.5 text-xs text-muted">For each document, the active workflow with the highest “from amount” at or below its amount applies. Documents below every threshold are approved automatically. Each step can be decided by its role or by an administrator, never by the requester, and one person decides at most one step of a request.</p>
      {editing && <WorkflowForm wf={editing === "new" ? null : editing} roles={roles} onClose={() => setEditing(null)} onDone={reload} />}
    </Card>
  );
}

function WorkflowForm({ wf, roles, onClose, onDone }: { wf: Workflow | null; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ entityType: wf?.entity_type ?? "purchase_order", name: wf?.name ?? "", minAmount: String(wf?.min_amount ?? 0), active: wf?.active ?? true });
  const [steps, setSteps] = useState(wf?.steps.map((s) => ({ name: s.name, roleKey: s.role_key })) ?? [{ name: "Manager approval", roleKey: "manager" }]);
  const { busy, error, run } = useAction();
  return (
    <Modal open title={wf ? `Edit ${wf.name}` : "New workflow"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(() => api(wf ? `/api/admin/workflows/${wf.id}` : "/api/admin/workflows", { method: wf ? "PUT" : "POST", json: { ...f, minAmount: Number(f.minAmount), steps } }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Applies to"><select className="input" value={f.entityType} onChange={(e) => setF({ ...f, entityType: e.target.value })}>{["purchase_order", "expense", "leave_request"].map((t) => <option key={t} value={t}>{label(t)}</option>)}</select></Field>
          <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>
          <Field label={f.entityType === "leave_request" ? "From (days)" : "From amount"}><input className="input" type="number" min={0} value={f.minAmount} onChange={(e) => setF({ ...f, minAmount: e.target.value })} /></Field>
        </div>
        <div className="label">Steps, in order</div>
        {steps.map((s, i) => (
          <div key={i} className="grid grid-cols-[24px_1fr_160px_auto] items-center gap-2">
            <span className="text-sm text-muted">{i + 1}.</span>
            <input className="input" value={s.name} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} required />
            <select className="input" value={s.roleKey} onChange={(e) => setSteps(steps.map((x, j) => (j === i ? { ...x, roleKey: e.target.value } : x)))}>{roles.map((r) => <option key={r.id} value={r.key}>{r.name}</option>)}</select>
            <button type="button" className="btn-ghost p-2" aria-label="Remove step" disabled={steps.length === 1} onClick={() => setSteps(steps.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
          </div>
        ))}
        <button type="button" className="btn-ghost text-xs" onClick={() => setSteps([...steps, { name: "Approval", roleKey: "admin" }])}><Plus size={14} /> Add step</button>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active</label>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

interface Job { id: number; kind: string; status: string; attempts: number; max_attempts: number; run_at: string; result: Record<string, unknown> | null; last_error: string | null; finished_at: string | null }
function Jobs() {
  const { data, reload } = useApi<{ kinds: string[]; recurring: { kind: string; everyMinutes: number }[]; jobs: Job[] }>("/api/admin/jobs", { refreshMs: 10_000 });
  const { busy, run } = useAction();
  const every = (m: number) => (m % 1440 === 0 ? `every ${m / 1440 === 1 ? "day" : `${m / 1440} days`}` : m % 60 === 0 ? `every ${m / 60 === 1 ? "hour" : `${m / 60} hours`}` : `every ${m} min`);
  return (
    <div className="space-y-4">
      <Card title="Scheduled jobs">
        <div className="grid gap-3 sm:grid-cols-3">
          {data?.recurring.map((r) => (
            <div key={r.kind} className="rounded-lg border border-line p-3">
              <div className="mono text-sm">{r.kind}</div>
              <div className="text-xs text-muted">{every(r.everyMinutes)}</div>
              <button className="btn-secondary mt-2 px-2.5 py-1 text-xs" disabled={busy} onClick={() => run(() => api("/api/admin/jobs", { method: "POST", json: { kind: r.kind } }), reload)}><Play size={12} /> Run now</button>
            </div>
          ))}
        </div>
      </Card>
      <Card pad={false} title="Recent runs">
        <Table rows={data?.jobs} columns={[
          { key: "id", label: "#", className: "mono text-xs text-muted" },
          { key: "kind", label: "Job", className: "mono" },
          { key: "status", label: "Status", render: (j) => <><Badge>{j.status}</Badge>{j.attempts > 1 && <span className="ml-1 text-xs text-muted">try {j.attempts}/{j.max_attempts}</span>}</> },
          { key: "run_at", label: "Scheduled", render: (j) => <span className="text-muted">{dateTime(j.run_at)}</span> },
          { key: "result", label: "Result", render: (j) => j.last_error ? <span className="text-xs text-bad">{j.last_error}</span> : j.result ? <span className="mono text-xs text-muted">{Object.entries(j.result).map(([k, v]) => `${k}: ${v}`).join(" · ")}</span> : "—" },
          { key: "actions", label: "", align: "right", render: (j) => j.status === "failed" ? <ActionButton path={`/api/admin/jobs/${j.id}/retry`} label="Retry" onDone={reload} /> : null },
        ]} />
      </Card>
    </div>
  );
}

function Audit() {
  const [prefix, setPrefix] = useState("");
  const { data } = useApi<{ events: { id: number; actor: string; action: string; target: string; data: Record<string, unknown>; ip: string | null; created_at: string }[] }>(`/api/admin/audit${prefix ? `?action=${prefix}` : ""}`);
  return (
    <Card pad={false} title="Audit log" actions={<select className="input w-44 py-1 text-xs" value={prefix} onChange={(e) => setPrefix(e.target.value)}><option value="">All actions</option>{["auth", "invoice", "expense", "po", "approval", "member", "role", "workflow", "payroll", "employee", "quotation", "lead", "project"].map((p) => <option key={p} value={p}>{p}.*</option>)}</select>}>
      <Table rows={data?.events} columns={[
        { key: "created_at", label: "When", render: (e) => <span className="whitespace-nowrap text-muted">{dateTime(e.created_at)}</span> },
        { key: "actor", label: "Who" },
        { key: "action", label: "Action", className: "mono" },
        { key: "target", label: "Target", className: "mono text-xs text-muted" },
        { key: "data", label: "Details", render: (e) => Object.keys(e.data).length ? <span className="mono text-xs text-muted">{JSON.stringify(e.data).slice(0, 120)}</span> : null },
      ]} />
    </Card>
  );
}

function Companies() {
  const { data, reload } = useApi<{ companies: { id: number; name: string; currency: string; members: number; created_at: string }[] }>("/api/admin/companies");
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ name: "", currency: "USD", taxRate: "8" });
  const { busy, error, run } = useAction();
  return (
    <Card pad={false} title="Companies in this organization" actions={<button className="btn-primary px-2.5 py-1 text-xs" onClick={() => setAdding(true)}><Plus size={14} /> Company</button>}>
      <Table rows={data?.companies} columns={[{ key: "name", label: "Company" }, { key: "currency", label: "Currency" }, { key: "members", label: "Members", align: "right" }]} />
      <p className="border-t border-line px-4 py-2.5 text-xs text-muted">Each company keeps its own books, stock, people and workflows. Switch between companies from the menu at the top left.</p>
      {adding && (
        <Modal open title="New company" onClose={() => setAdding(false)}>
          <form className="grid grid-cols-3 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/admin/companies", { method: "POST", json: { name: f.name, currency: f.currency, taxRate: Number(f.taxRate) / 100 } }), () => { reload(); setAdding(false); }); }}>
            <div className="col-span-3"><Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required autoFocus /></Field></div>
            <Field label="Currency"><input className="input uppercase" maxLength={3} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })} required /></Field>
            <Field label="Default tax (%)"><input className="input" type="number" min={0} max={50} step="0.01" value={f.taxRate} onChange={(e) => setF({ ...f, taxRate: e.target.value })} /></Field>
            <p className="col-span-3 text-xs text-muted">It starts with the standard chart of accounts, a default tax rate and approval workflows, and you as its administrator.</p>
            <div className="col-span-3"><ErrorNote error={error} /></div>
            <div className="col-span-3 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={() => setAdding(false)}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
          </form>
        </Modal>
      )}
    </Card>
  );
}
