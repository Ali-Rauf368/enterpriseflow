"use client";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money, num, today } from "@/lib/format";
import { useCan } from "@/lib/session";
import { ActionButton, ApprovalTrail, Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, Tabs, useAction, type Approval } from "@/components/ui";

interface Employee { id: number; name: string; email: string; title: string; department: string | null; department_id: number | null; annual_salary?: number; hired_on: string; status: string }
interface Leave { id: number; employee: string; kind: string; start_date: string; end_date: string; days: number; status: string; reason: string; requested_by: string; approval: Approval | null }
interface Dept { id: number; name: string; headcount: number }
type Tab = "employees" | "attendance" | "leave" | "departments";

function HrPage() {
  const [tab, setTab] = useState<Tab>((useSearchParams().get("tab") as Tab) ?? "employees");
  const [hiring, setHiring] = useState(false), [requesting, setRequesting] = useState(false), [editing, setEditing] = useState<Employee | null>(null), [addingDept, setAddingDept] = useState(false);
  const employees = useApi<{ employees: Employee[] }>("/api/hr/employees");
  const leave = useApi<{ requests: Leave[] }>("/api/hr/leave");
  const depts = useApi<{ departments: Dept[] }>("/api/hr/departments");
  const canWrite = useCan("hr.write"), canManage = useCan("hr.manage"), seesPay = useCan("hr.salary");
  const reload = () => { employees.reload(); leave.reload(); depts.reload(); };
  const pending = leave.data?.requests.filter((r) => r.status === "pending").length ?? 0;

  return (
    <>
      <PageHeader title="Employees & attendance" subtitle={seesPay ? "Directory, compensation, attendance and time off" : "Directory, attendance and time off"}
        actions={<>
          {canWrite && <button className="btn-secondary" onClick={() => setRequesting(true)}>Request leave</button>}
          {canManage && seesPay && tab === "employees" && <button className="btn-primary" onClick={() => setHiring(true)}><Plus size={16} /> Add employee</button>}
          {canManage && tab === "departments" && <button className="btn-primary" onClick={() => setAddingDept(true)}><Plus size={16} /> Add department</button>}
        </>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "employees", label: "Employees" }, { id: "attendance", label: "Attendance" }, { id: "leave", label: pending ? `Leave (${pending} pending)` : "Leave" }, { id: "departments", label: "Departments" }]} />

      {tab === "employees" && (
        <Card pad={false}>
          <Table rows={employees.data?.employees} onRow={canManage ? setEditing : undefined} columns={[
            { key: "name", label: "Name", render: (e) => <><div className="font-medium">{e.name}</div><div className="text-xs text-muted">{e.email}</div></> },
            { key: "title", label: "Title" },
            { key: "department", label: "Department", render: (e) => e.department ?? "—" },
            { key: "hired_on", label: "Hired", render: (e) => date(e.hired_on) },
            { key: "status", label: "Status", render: (e) => <Badge>{e.status}</Badge> },
            ...(seesPay ? [{ key: "annual_salary", label: "Salary", align: "right" as const, render: (e: Employee) => money(e.annual_salary) }] : []),
          ]} />
        </Card>
      )}
      {tab === "attendance" && <Attendance employees={employees.data?.employees ?? []} />}
      {tab === "leave" && (
        <Card pad={false} title="Leave requests" actions={<Link href="/approvals" className="text-xs text-accent hover:underline">Decide in Approvals →</Link>}>
          <Table rows={leave.data?.requests} columns={[
            { key: "employee", label: "Employee", render: (r) => <><div>{r.employee}</div><div className="text-xs text-muted">by {r.requested_by}</div></> },
            { key: "kind", label: "Type", render: (r) => <span className="capitalize">{r.kind}</span> },
            { key: "start_date", label: "Dates", render: (r) => `${date(r.start_date)} – ${date(r.end_date)}` },
            { key: "days", label: "Days", align: "right" },
            { key: "status", label: "Status", render: (r) => <><Badge>{r.status}</Badge><ApprovalTrail a={r.approval} /></> },
            { key: "actions", label: "", align: "right", render: (r) => r.status === "pending" && canWrite ? <ActionButton path={`/api/hr/leave/${r.id}/cancel`} label="Withdraw" variant="btn-ghost" onDone={reload} confirm="Withdraw this leave request?" /> : null },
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
      {addingDept && <DeptForm onClose={() => setAddingDept(false)} onDone={reload} />}
    </>
  );
}
export default function Page() { return <Suspense><HrPage /></Suspense>; }

const STATUS_CELL: Record<string, string> = { present: "bg-ok/20 text-ok", remote: "bg-info/20 text-info", half_day: "bg-warn/20 text-warn", absent: "bg-bad/20 text-bad", leave: "bg-accent/15 text-accent" };
const STATUS_SHORT: Record<string, string> = { present: "P", remote: "R", half_day: "½", absent: "A", leave: "L" };
interface Att { employee_id: number; work_date: string; status: string; hours: number; check_in: string | null; check_out: string | null }

function monday(d: Date) { const x = new Date(d); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x; }
function Attendance({ employees }: { employees: Employee[] }) {
  const [weekStart, setWeekStart] = useState(() => monday(new Date(`${today()}T00:00:00Z`)));
  const days = Array.from({ length: 5 }, (_, i) => { const d = new Date(weekStart); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10); });
  const { data, reload } = useApi<{ attendance: Att[]; summary: { employee_id: number; hours: number; absences: number }[] }>(`/api/hr/attendance?from=${days[0]}&to=${days[4]}`);
  const [cell, setCell] = useState<{ employee: Employee; day: string; att?: Att } | null>(null);
  const canWrite = useCan("hr.write");
  const byKey = new Map((data?.attendance ?? []).map((a) => [`${a.employee_id}:${a.work_date}`, a]));
  const shift = (n: number) => { const d = new Date(weekStart); d.setUTCDate(d.getUTCDate() + n * 7); setWeekStart(d); };
  return (
    <Card pad={false} title={<div className="flex items-center gap-2"><button className="btn-ghost p-1" onClick={() => shift(-1)} aria-label="Previous week"><ChevronLeft size={16} /></button><span>Week of {date(days[0])}</span><button className="btn-ghost p-1" onClick={() => shift(1)} aria-label="Next week"><ChevronRight size={16} /></button></div>}
      actions={<div className="hidden gap-2 text-[11px] sm:flex">{Object.entries(STATUS_SHORT).map(([k, v]) => <span key={k} className={`rounded px-1.5 py-0.5 ${STATUS_CELL[k]}`}>{v} {k.replace("_", " ")}</span>)}</div>}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted"><th className="px-4 py-2.5 font-medium">Employee</th>
            {days.map((d) => <th key={d} className="px-2 py-2.5 text-center font-medium">{new Date(`${d}T00:00:00Z`).toLocaleDateString("en-US", { weekday: "short", day: "numeric", timeZone: "UTC" })}</th>)}
            <th className="px-4 py-2.5 text-right font-medium">Hours</th></tr></thead>
          <tbody>
            {employees.filter((e) => e.status !== "terminated").map((e) => (
              <tr key={e.id} className="table-row">
                <td className="px-4 py-2"><div className="font-medium">{e.name}</div><div className="text-xs text-muted">{e.title}</div></td>
                {days.map((d) => {
                  const a = byKey.get(`${e.id}:${d}`);
                  return (
                    <td key={d} className="px-2 py-2 text-center">
                      <button disabled={!canWrite} onClick={() => setCell({ employee: e, day: d, att: a })} title={a ? `${a.status}${a.check_in ? ` ${a.check_in.slice(0, 5)}–${a.check_out?.slice(0, 5) ?? "?"}` : ""} · ${a.hours} h` : "Not recorded"}
                        className={`inline-grid h-8 w-12 place-items-center rounded-md text-xs font-semibold ${a ? STATUS_CELL[a.status] : "border border-dashed border-line text-subtle hover:border-accent"}`}>
                        {a ? (a.hours ? `${num(a.hours)}h` : STATUS_SHORT[a.status]) : "+"}
                      </button>
                    </td>
                  );
                })}
                <td className="px-4 py-2 text-right tabular-nums">{num(data?.summary.find((s) => s.employee_id === e.id)?.hours ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cell && <AttendanceForm {...cell} onClose={() => setCell(null)} onDone={reload} />}
    </Card>
  );
}

function AttendanceForm({ employee, day, att, onClose, onDone }: { employee: Employee; day: string; att?: Att; onClose: () => void; onDone: () => void }) {
  const [status, setStatus] = useState(att?.status ?? "present"), [checkIn, setIn] = useState(att?.check_in?.slice(0, 5) ?? "09:00"), [checkOut, setOut] = useState(att?.check_out?.slice(0, 5) ?? "17:30");
  const { busy, error, run } = useAction();
  const timed = status === "present" || status === "remote" || status === "half_day";
  return (
    <Modal open title={`${employee.name} · ${date(day)}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/hr/attendance", { method: "POST", json: { employeeId: employee.id, workDate: day, status, ...(timed ? { checkIn, checkOut } : {}) } }), () => { onDone(); onClose(); }); }}>
        <Field label="Status"><select className="input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="present">Present</option><option value="remote">Remote</option><option value="half_day">Half day</option><option value="absent">Absent</option><option value="leave">On leave</option></select></Field>
        {timed && <div className="grid grid-cols-2 gap-3"><Field label="Check in"><input className="input" type="time" value={checkIn} onChange={(e) => setIn(e.target.value)} required /></Field><Field label="Check out"><input className="input" type="time" value={checkOut} onChange={(e) => setOut(e.target.value)} required /></Field></div>}
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}

function DeptForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Add department" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/hr/departments", { method: "POST", json: { name } }), () => { onDone(); onClose(); }); }}>
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus /></Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Create</button></div>
      </form>
    </Modal>
  );
}

function EmployeeForm({ employee, depts, onClose, onDone }: { employee?: Employee; depts: Dept[]; onClose: () => void; onDone: () => void }) {
  const seesPay = useCan("hr.salary");
  const [f, setF] = useState({ name: employee?.name ?? "", email: employee?.email ?? "", title: employee?.title ?? "", departmentId: String(employee?.department_id ?? ""), annualSalary: String(employee?.annual_salary ?? ""), status: employee?.status ?? "active" });
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = { name: f.name, title: f.title, departmentId: f.departmentId ? Number(f.departmentId) : null, ...(seesPay ? { annualSalary: Number(f.annualSalary) } : {}), ...(employee ? { status: f.status } : { email: f.email }) };
    run(() => api(employee ? `/api/hr/employees/${employee.id}` : "/api/hr/employees", { method: employee ? "PATCH" : "POST", json: body }), () => { onDone(); onClose(); });
  }
  return (
    <Modal open title={employee ? `Edit ${employee.name}` : "Add employee"} onClose={onClose}>
      <form className="grid grid-cols-2 gap-3" onSubmit={submit}>
        <Field label="Full name"><input className="input" value={f.name} onChange={set("name")} required /></Field>
        <Field label="Work email"><input className="input" type="email" value={f.email} onChange={set("email")} required disabled={Boolean(employee)} /></Field>
        <Field label="Job title"><input className="input" value={f.title} onChange={set("title")} required /></Field>
        <Field label="Department"><select className="input" value={f.departmentId} onChange={set("departmentId")}><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        {seesPay && <Field label="Annual salary"><input className="input" type="number" min={0} step="100" value={f.annualSalary} onChange={set("annualSalary")} required /></Field>}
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
        <p className="col-span-2 text-xs text-muted">The request goes to the leave approval workflow. Approved days appear on the attendance sheet.</p>
        <div className="col-span-2"><ErrorNote error={error} /></div>
        <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Submit</button></div>
      </form>
    </Modal>
  );
}
