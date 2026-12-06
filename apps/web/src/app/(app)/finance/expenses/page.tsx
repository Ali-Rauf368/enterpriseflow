"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money, today } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Stat, Table, useAction } from "@/components/ui";

interface Expense { id: number; description: string; account: string; account_code: string; supplier: string | null; project: string | null; amount: number; incurred_on: string; status: string; submitted_by: string }

export default function ExpensesPage() {
  const expenses = useApi<{ expenses: Expense[] }>("/api/finance/expenses");
  const [adding, setAdding] = useState(false);
  const canSubmit = useCan("finance.write");
  const rows = expenses.data?.expenses ?? [];
  const month = today().slice(0, 7);
  const sum = (f: (e: Expense) => boolean) => rows.filter(f).reduce((s, e) => s + e.amount, 0);
  return (
    <>
      <PageHeader title="Expenses" subtitle="Submitted expenses follow the company's approval workflow and post to the ledger once approved."
        actions={canSubmit && <button className="btn-primary" onClick={() => setAdding(true)}><Plus size={16} /> Submit expense</button>} />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label="Approved this month" value={money(sum((e) => e.status === "approved" && e.incurred_on.startsWith(month)))} />
        <Stat label="Awaiting approval" value={money(sum((e) => e.status === "pending_approval"))} hint={`${rows.filter((e) => e.status === "pending_approval").length} expenses`} tone="warn" />
        <Stat label="Rejected (last 300)" value={money(sum((e) => e.status === "rejected"))} />
      </div>
      <Card pad={false}>
        <Table rows={expenses.data?.expenses} columns={[
          { key: "incurred_on", label: "Date", render: (e) => date(e.incurred_on) },
          { key: "description", label: "Description", render: (e) => <><div>{e.description}</div><div className="text-xs text-muted">{e.submitted_by}</div></> },
          { key: "account", label: "Account", render: (e) => <><span className="mono text-xs text-muted">{e.account_code}</span> {e.account}</> },
          { key: "project", label: "Project", render: (e) => e.project ? <span className="mono text-xs">{e.project}</span> : "—" },
          { key: "status", label: "Status", render: (e) => <Badge>{e.status}</Badge> },
          { key: "amount", label: "Amount", align: "right", render: (e) => money(e.amount, true) },
        ]} />
      </Card>
      {adding && <NewExpense onClose={() => setAdding(false)} onDone={expenses.reload} />}
    </>
  );
}

function NewExpense({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const accounts = useApi<{ accounts: { code: string; name: string }[]; expenseAccounts: string[] }>("/api/finance/accounts").data;
  const projects = useApi<{ projects: { id: number; code: string; name: string; status: string }[] }>("/api/projects").data?.projects ?? [];
  const [f, setF] = useState({ accountCode: "", description: "", amount: "", incurredOn: today(), projectId: "" });
  const { busy, error, run } = useAction();
  const [result, setResult] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const options = accounts?.accounts.filter((a) => accounts.expenseAccounts.includes(a.code)) ?? [];
  return (
    <Modal open title="Submit expense" onClose={onClose}>
      {result ? (
        <div className="space-y-4 text-sm"><p>{result}</p><div className="flex justify-end"><button className="btn-primary" onClick={onClose}>Done</button></div></div>
      ) : (
        <form className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); run(async () => {
          const r = await api<{ status: string }>("/api/finance/expenses", { method: "POST", json: { accountCode: f.accountCode, description: f.description, amount: Number(f.amount), incurredOn: f.incurredOn, projectId: f.projectId ? Number(f.projectId) : undefined } });
          setResult(r.status === "approved" ? "Approved automatically (below the approval threshold) and booked to the ledger." : "Submitted. It will be booked once the approvers in its workflow approve it.");
        }, onDone); }}>
          <div className="col-span-2"><Field label="Description"><input className="input" value={f.description} onChange={set("description")} required autoFocus /></Field></div>
          <Field label="Category"><select className="input" value={f.accountCode} onChange={set("accountCode")} required><option value="">Choose…</option>{options.map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}</select></Field>
          <Field label="Amount"><input className="input" type="number" min={0.01} step="0.01" value={f.amount} onChange={set("amount")} required /></Field>
          <Field label="Date"><input className="input" type="date" value={f.incurredOn} onChange={set("incurredOn")} /></Field>
          <Field label="Project (optional)"><select className="input" value={f.projectId} onChange={set("projectId")}><option value="">—</option>{projects.filter((p) => p.status !== "completed" && p.status !== "cancelled").map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>
          <div className="col-span-2"><ErrorNote error={error} /></div>
          <div className="col-span-2 flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Submit</button></div>
        </form>
      )}
    </Modal>
  );
}
