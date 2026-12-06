"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { ActionButton, Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, Tabs, useAction } from "@/components/ui";

interface Employee { id: number; name: string; email: string; title: string; department: string | null; department_id: number | null; annual_salary?: number; hired_on: string; status: string }
interface Leave { id: number; employee: string; kind: string; start_date: string; end_date: string; days: number; status: string; reason: string; decided_by: string | null }
interface Dept { id: number; name: string; headcount: number }

export default function HrPage() {
  const [tab, setTab] = useState<"employees" | "leave" | "departments">("employees");
  const [hiring, setHiring] = useState(false), [requesting, setRequesting] = useState(false), [editing, setEditing] = useState<Employee | null>(null);
  const employees = useApi<{ employees: Employee[] }>("/api/hr/employees");
  const leave = useApi<{ requests: Leave[] }>("/api/hr/leave");
  const depts = useApi<{ departments: Dept[] }>("/api/hr/departments");
  const canStaff = useCan("staff"), canManage = useCan("manager");
  const reload = () => { employees.reload(); leave.reload(); depts.reload(); };
  const pending = leave.data?.requests.filter((r) => r.status === "pending").length ?? 0;

  return (
    <>
      <PageHeader title="Employees & leave" subtitle={canManage ? "Directory, compensation and time off" : "Directory and time off. Salaries are visible to managers only."}
        actions={<>
          {canStaff && <button className="btn-secondary" onClick={() => setRequesting(true)}>Request leave</button>}
          {canManage && <button className="btn-primary" onClick={() => setHiring(true)}><Plus size={16} /> Add employee</button>}
        </>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "employees", label: "Employees" }, { id: "leave", label: pending ? `Leave (${pending} pending)` : "Leave" }, { id: "departments", label: "Departments" }]} />

      {tab === "employees" && (
        <Card pad={false}>
          <Table rows={employees.data?.employees} onRow={canManage ? setEditing : undefined} columns={[
            { key: "name", label: "Name", render: (e) => <><div className="font-medium">{e.name}</div><div className="text-xs text-muted">{e.email}</div></> },
            { key: "title", label: "Title" },
            { key: "department", label: "Department", render: (e) => e.department ?? "—" },
            { key: "hired_on", label: "Hired", render: (e) => date(e.hired_on) },
            { key: "status", label: "Status", render: (e) => <Badge>{e.status}</Badge> },
            ...(canManage ? [{ key: "annual_salary", label: "Salary", align: "right" as const, render: (e: Employee) => money(e.annual_salary) }] : []),
          ]} />
        </Card>
      )}
      {tab === "leave" && (
        <Card pad={false}>
          <Table rows={leave.data?.requests} columns={[
            { key: "employee", label: "Employee" },
            { key: "kind", label: "Type", render: (r) => <span className="capitalize">{r.kind}</span> },
            { key: "start_date", label: "Dates", render: (r) => `${date(r.start_date)} – ${date(r.end_date)}` },
            { key: "days", label: "Days", align: "right" },
            { key: "status", label: "Status", render: (r) => <><Badge>{r.status}</Badge>{r.decided_by && <div className="mt-0.5 text-xs text-muted">by {r.decided_by}</div>}</> },
            { key: "actions", label: "", align: "right", render: (r) => r.status === "pending" && canManage ? (
              <div className="flex justify-end gap-1.5">
                <ActionButton path={`/api/hr/leave/${r.id}/decision`} body={{ approve: true }} label="Approve" variant="btn-ok" onDone={reload} />
                <ActionButton path={`/api/hr/leave/${r.id}/decision`} body={{ approve: false }} label="Reject" variant="btn-ghost" onDone={reload} />
              </div>
            ) : null },
          ]} />
        </Card>
      )}
      {tab === "departments" && (
        <Card pad={false}>
          <Table rows={depts.data?.departments} columns={[{ key: "name", label: "Department" }, { key: "headcount", label: "Headcount", align: "right" }]} />
        </Card>
      )}

      {hiring && <EmployeeForm depts={depts.data?.departments ?? []} onClose={() => setHiring(false)} onDone={reload} />}
      {editing && <EmployeeForm employee={editing} depts={depts.data?.departments ?? []} onClose={() => setEditing(null)} onDone={reload} />}
      {requesting && <LeaveForm employees={employees.data?.employees ?? []} onClose={() => setRequesting(false)} onDone={reload} />}
    </>
  );
}

function EmployeeForm({ employee, depts, onClose, onDone }: { employee?: Employee; depts: Dept[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: employee?.name ?? "", email: employee?.email ?? "", title: employee?.title ?? "", departmentId: String(employee?.department_id ?? ""), annualSalary: String(employee?.annual_salary ?? ""), status: employee?.status ?? "active" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = { name: f.name, title: f.title, departmentId: f.departmentId ? Number(f.departmentId) : null, annualSalary: Number(f.annualSalary), ...(employee ? { status: f.status } : { email: f.email }) };
    run(() => api(employee ? `/api/hr/employees/${employee.id}` : "/api/hr/employees", { method: employee ? "PATCH" : "POST", json: body }), () => { onDone(); onClose(); });
  }
  return (
    <Modal open title={employee ? `Edit ${employee.name}` : "Add employee"} onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={submit}>
        <Field label="Full name"><input className="input" value={f.name} onChange={set("name")} required /></Field>
        <Field label="Work email"><input className="input" type="email" value={f.email} onChange={set("email")} required disabled={Boolean(employee)} /></Field>
        <Field label="Job title"><input className="input" value={f.title} onChange={set("title")} required /></Field>
        <Field label="Department"><select className="input" value={f.departmentId} onChange={set("departmentId")}><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        <Field label="Annual salary"><input className="input" type="number" min={0} step="100" value={f.annualSalary} onChange={set("annualSalary")} required /></Field>
        {employee && <Field label="Status"><select className="input" value={f.status} onChange={set("status")}><option value="active">Active</option><option value="on_leave">On leave</option><option value="terminated">Terminated</option></select></Field>}
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function LeaveForm({ employees, onClose, onDone }: { employees: Employee[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ employeeId: "", kind: "vacation", startDate: "", endDate: "", reason: "" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open title="Request leave" onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/hr/leave", { method: "POST", json: { ...f, employeeId: Number(f.employeeId) } }), () => { onDone(); onClose(); }); }}>
        <Field label="Employee"><select className="input" value={f.employeeId} onChange={set("employeeId")} required><option value="">Choose…</option>{employees.filter((e) => e.status !== "terminated").map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select></Field>
        <Field label="Type"><select className="input" value={f.kind} onChange={set("kind")}><option value="vacation">Vacation</option><option value="sick">Sick</option><option value="unpaid">Unpaid</option><option value="other">Other</option></select></Field>
        <Field label="First day"><input className="input" type="date" value={f.startDate} onChange={set("startDate")} required /></Field>
        <Field label="Last day"><input className="input" type="date" min={f.startDate} value={f.endDate} onChange={set("endDate")} required /></Field>
        <div className="col-span-2"><Field label="Note (optional)"><input className="input" value={f.reason} onChange={set("reason")} /></Field></div>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Submit</button></div>
      </form>
    </Modal>
  );
}
