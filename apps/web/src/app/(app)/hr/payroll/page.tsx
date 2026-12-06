"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money } from "@/lib/format";
import { useCan } from "@/lib/session";
import { ActionButton, Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, useAction } from "@/components/ui";

interface Run { id: number; period: string; status: string; gross: number; tax: number; net: number; employees: number; posted_at: string | null; created_by: string }
interface PayrollRecord { id: number; name: string; title: string; gross: number; tax: number; net: number }

const nextPeriod = (runs: Run[]) => {
  const d = new Date();
  for (let i = 0; i < 24; i++) {
    const p = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    if (!runs.some((r) => r.period === p)) return p;
    d.setMonth(d.getMonth() + 1);
  }
  return "";
};

export default function PayrollPage() {
  const runs = useApi<{ runs: Run[] }>("/api/hr/payroll");
  const [open, setOpen] = useState<Run | null>(null), [creating, setCreating] = useState(false);
  const isAdmin = useCan("payroll.post");
  if (runs.error) return <p className="text-bad">{runs.error}</p>;
  return (
    <>
      <PageHeader title="Payroll" subtitle="Payroll managers draft monthly runs; posting (payroll.post) pays net salaries and books withheld tax"
        actions={<button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> Draft run</button>} />
      <Card pad={false}>
        <Table rows={runs.data?.runs} onRow={setOpen} columns={[
          { key: "period", label: "Period", className: "mono" },
          { key: "employees", label: "Employees", align: "right" },
          { key: "gross", label: "Gross", align: "right", render: (r) => money(r.gross, true) },
          { key: "tax", label: "Tax withheld", align: "right", render: (r) => money(r.tax, true) },
          { key: "net", label: "Net pay", align: "right", render: (r) => money(r.net, true) },
          { key: "status", label: "Status", render: (r) => <><Badge>{r.status}</Badge>{r.posted_at && <div className="mt-0.5 text-xs text-muted">{date(r.posted_at)}</div>}</> },
          { key: "actions", label: "", align: "right", render: (r) => r.status === "draft" && isAdmin ? <ActionButton path={`/api/hr/payroll/${r.id}/post`} label="Post & pay" variant="btn-primary" onDone={runs.reload} confirm={`Post payroll ${r.period}? This pays ${money(r.net, true)} from cash.`} /> : null },
        ]} />
      </Card>
      {open && <RunDetail run={open} onClose={() => setOpen(null)} />}
      {creating && <NewRun suggested={nextPeriod(runs.data?.runs ?? [])} onClose={() => setCreating(false)} onDone={runs.reload} />}
    </>
  );
}

function RunDetail({ run, onClose }: { run: Run; onClose: () => void }) {
  const { data } = useApi<{ records: PayrollRecord[] }>(`/api/hr/payroll/${run.id}`);
  return (
    <Modal open title={`Payroll ${run.period}`} onClose={onClose}>
      <Table rows={data?.records} columns={[
        { key: "name", label: "Employee", render: (s) => <><div>{s.name}</div><div className="text-xs text-muted">{s.title}</div></> },
        { key: "gross", label: "Gross", align: "right", render: (s) => money(s.gross, true) },
        { key: "tax", label: "Tax", align: "right", render: (s) => money(s.tax, true) },
        { key: "net", label: "Net", align: "right", render: (s) => money(s.net, true) },
      ]} />
    </Modal>
  );
}

function NewRun({ suggested, onClose, onDone }: { suggested: string; onClose: () => void; onDone: () => void }) {
  const [period, setPeriod] = useState(suggested);
  const { busy, error, run } = useAction();
  return (
    <Modal open title="Draft payroll run" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/hr/payroll", { method: "POST", json: { period } }), () => { onDone(); onClose(); }); }}>
        <Field label="Period"><input className="input" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} required /></Field>
        <p className="text-xs text-muted">Creates one payroll record per active employee: 1/12 of annual salary, with 20% withheld for tax.</p>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Draft run</button></div>
      </form>
    </Modal>
  );
}
