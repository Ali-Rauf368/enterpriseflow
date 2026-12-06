"use client";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { date, money, today } from "@/lib/format";
import { useCan } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, Modal, PageHeader, Table, Tabs, useAction } from "@/components/ui";

interface Acct { code: string; name: string; type: string; debit: number; credit: number; balance: number }
interface Entry { id: number; entry_date: string; memo: string; source: string; created_by: string; lines: { code: string; name: string; debit: number; credit: number }[] }

const yearStart = () => `${new Date().getFullYear()}-01-01`;

export default function LedgerPage() {
  const [tab, setTab] = useState<"reports" | "journal" | "accounts" | "tax">("reports");
  const [from, setFrom] = useState(yearStart()), [to, setTo] = useState(today());
  const [posting, setPosting] = useState(false);
  const reports = useApi(`/api/finance/reports?from=${from}&to=${to}`);
  const journal = useApi<{ entries: Entry[] }>(tab === "journal" ? "/api/finance/journal?limit=200" : null);
  const accounts = useApi<{ accounts: Acct[] }>("/api/finance/accounts");
  const canPost = useCan("finance.post");
  const r = reports.data;

  return (
    <>
      <PageHeader title="Ledger & reports" subtitle="Double-entry general ledger. Every invoice, payment, receipt and payroll run posts here."
        actions={canPost && <button className="btn-primary" onClick={() => setPosting(true)}><Plus size={16} /> Journal entry</button>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: "reports", label: "Financial statements" }, { id: "journal", label: "Journal" }, { id: "accounts", label: "Chart of accounts" }, { id: "tax", label: "Tax rates" }]} />

      {tab === "reports" && (
        <>
          <div className="mb-4 flex flex-wrap items-end gap-3">
            <Field label="P&L from"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="to (balance sheet as of)"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
          {!r ? <p className="text-sm text-muted">Loading…</p> : (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title={`Profit & loss · ${date(from)} – ${date(to)}`}>
                <Statement sections={[["Revenue", r.profitAndLoss.revenue, r.profitAndLoss.totalRevenue], ["Expenses", r.profitAndLoss.expenses, r.profitAndLoss.totalExpenses]]} />
                <Total label="Net income" value={r.profitAndLoss.netIncome} strong tone={r.profitAndLoss.netIncome < 0 ? "text-bad" : "text-ok"} />
              </Card>
              <Card title={`Balance sheet · as of ${date(to)}`}>
                <Statement sections={[["Assets", r.balanceSheet.assets, r.balanceSheet.totalAssets], ["Liabilities", r.balanceSheet.liabilities, r.balanceSheet.totalLiabilities],
                  ["Equity", [...r.balanceSheet.equity, { code: "", name: "Retained earnings", balance: r.balanceSheet.retainedEarnings }], r.balanceSheet.totalEquity]]} />
                <Total label="Liabilities + equity" value={r.balanceSheet.totalLiabilities + r.balanceSheet.totalEquity} strong />
                {Math.abs(r.balanceSheet.totalAssets - r.balanceSheet.totalLiabilities - r.balanceSheet.totalEquity) < 0.005 ? <p className="mt-2 text-xs text-ok">✓ Balanced</p> : <p className="mt-2 text-xs text-bad">Out of balance</p>}
              </Card>
              <Card title={`Trial balance · as of ${date(to)}`} className="lg:col-span-2" pad={false}>
                <Table rows={r.trialBalance.rows as Acct[]} columns={[
                  { key: "code", label: "Code", className: "mono" }, { key: "name", label: "Account" }, { key: "type", label: "Type", render: (a) => <span className="capitalize text-muted">{a.type}</span> },
                  { key: "debit", label: "Debits", align: "right", render: (a) => money(a.debit, true) }, { key: "credit", label: "Credits", align: "right", render: (a) => money(a.credit, true) },
                ]} />
                <div className="flex justify-end gap-8 border-t border-line px-4 py-2.5 text-sm font-semibold tabular-nums"><span>{money(r.trialBalance.debits, true)}</span><span>{money(r.trialBalance.credits, true)}</span></div>
              </Card>
            </div>
          )}
        </>
      )}

      {tab === "journal" && (
        <Card pad={false}>
          <Table rows={journal.data?.entries} columns={[
            { key: "entry_date", label: "Date", render: (e) => <span className="whitespace-nowrap">{date(e.entry_date)}</span> },
            { key: "memo", label: "Memo", render: (e) => <><div>{e.memo}</div><div className="text-xs text-muted">JE-{e.id} · {e.created_by}</div></> },
            { key: "source", label: "Source", render: (e) => <Badge tone="accent">{e.source}</Badge> },
            { key: "lines", label: "Lines", render: (e) => (
              <div className="mono space-y-0.5 text-xs">
                {e.lines.map((l, i) => <div key={i} className={l.credit ? "pl-6" : ""}>{l.code} {l.name} <span className="text-muted">{l.debit ? `Dr ${money(l.debit, true)}` : `Cr ${money(l.credit, true)}`}</span></div>)}
              </div>
            ) },
          ]} />
        </Card>
      )}

      {tab === "accounts" && (
        <Card pad={false}>
          <Table rows={accounts.data?.accounts} columns={[
            { key: "code", label: "Code", className: "mono" }, { key: "name", label: "Account" }, { key: "type", label: "Type", render: (a) => <span className="capitalize">{a.type}</span> },
            { key: "balance", label: "Balance", align: "right", render: (a) => money(a.balance, true) },
          ]} />
        </Card>
      )}

      {tab === "tax" && <TaxRates />}

      {posting && <JournalEntryForm accounts={accounts.data?.accounts ?? []} onClose={() => setPosting(false)} onDone={() => { reports.reload(); journal.reload(); accounts.reload(); }} />}
    </>
  );
}

function Statement({ sections }: { sections: [string, { code: string; name: string; balance: number }[], number][] }) {
  return (
    <div className="space-y-4 text-sm">
      {sections.map(([title, rows, total]) => (
        <div key={title}>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{title}</div>
          {rows.map((a) => <div key={a.name} className="flex justify-between py-0.5"><span>{a.name}</span><span className="tabular-nums">{money(a.balance, true)}</span></div>)}
          <Total label={`Total ${title.toLowerCase()}`} value={total} />
        </div>
      ))}
    </div>
  );
}
const Total = ({ label, value, strong, tone }: { label: string; value: number; strong?: boolean; tone?: string }) => (
  <div className={`mt-1 flex justify-between border-t border-line pt-1 ${strong ? "text-base font-semibold" : "font-medium"}`}><span>{label}</span><span className={`tabular-nums ${tone ?? ""}`}>{money(value, true)}</span></div>
);

function JournalEntryForm({ accounts, onClose, onDone }: { accounts: Acct[]; onClose: () => void; onDone: () => void }) {
  const [memo, setMemo] = useState(""), [entryDate, setEntryDate] = useState(today());
  const [lines, setLines] = useState([{ account: "", debit: "", credit: "" }, { account: "", debit: "", credit: "" }]);
  const { busy, error, run } = useAction();
  const dr = lines.reduce((s, l) => s + Number(l.debit || 0), 0), cr = lines.reduce((s, l) => s + Number(l.credit || 0), 0);
  const set = (i: number, p: Partial<(typeof lines)[0]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)));
  return (
    <Modal open title="Manual journal entry" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); run(() => api("/api/finance/journal", { method: "POST", json: { memo, date: entryDate, lines: lines.map((l) => ({ account: l.account, debit: Number(l.debit || 0), credit: Number(l.credit || 0) })) } }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-[1fr_150px] gap-3">
          <Field label="Memo"><input className="input" value={memo} onChange={(e) => setMemo(e.target.value)} required placeholder="e.g. Office supplies" /></Field>
          <Field label="Date"><input className="input" type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} /></Field>
        </div>
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-[1fr_100px_100px_auto] gap-2">
            <select className="input" aria-label="Account" value={l.account} onChange={(e) => set(i, { account: e.target.value })} required><option value="">Account…</option>{accounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}</select>
            <input className="input" type="number" min={0} step="0.01" placeholder="Debit" value={l.debit} onChange={(e) => set(i, { debit: e.target.value, credit: "" })} />
            <input className="input" type="number" min={0} step="0.01" placeholder="Credit" value={l.credit} onChange={(e) => set(i, { credit: e.target.value, debit: "" })} />
            <button type="button" className="btn-ghost p-2" aria-label="Remove line" disabled={lines.length <= 2} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
          </div>
        ))}
        <div className="flex items-center justify-between">
          <button type="button" className="btn-ghost text-xs" onClick={() => setLines([...lines, { account: "", debit: "", credit: "" }])}><Plus size={14} /> Add line</button>
          <span className={`text-sm tabular-nums ${Math.abs(dr - cr) < 0.005 && dr > 0 ? "text-ok" : "text-warn"}`}>Dr {money(dr, true)} · Cr {money(cr, true)}</span>
        </div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy || Math.abs(dr - cr) >= 0.005 || dr === 0}>Post entry</button></div>
      </form>
    </Modal>
  );
}

interface Tax { id: number; name: string; rate: number; is_default: boolean; active: boolean }
function TaxRates() {
  const { data, reload } = useApi<{ taxRates: Tax[] }>("/api/finance/tax-rates");
  const canEdit = useCan("finance.settings");
  const [editing, setEditing] = useState<Tax | "new" | null>(null);
  return (
    <Card pad={false} title="Sales tax rates" actions={canEdit && <button className="btn-secondary px-2.5 py-1 text-xs" onClick={() => setEditing("new")}><Plus size={14} /> Add rate</button>}>
      <Table rows={data?.taxRates} onRow={canEdit ? setEditing : undefined} columns={[
        { key: "name", label: "Name", render: (t) => <>{t.name}{t.is_default && <Badge tone="accent">default</Badge>}</> },
        { key: "rate", label: "Rate", align: "right", render: (t) => `${(t.rate * 100).toFixed(2)}%` },
        { key: "active", label: "Status", render: (t) => <Badge tone={t.active ? "ok" : "subtle"}>{t.active ? "active" : "inactive"}</Badge> },
      ]} />
      <p className="border-t border-line px-4 py-2.5 text-xs text-muted">Invoices and quotations copy the rate when they're issued, so changing a rate never alters existing documents. Collected tax is held in account 2200 until remitted.</p>
      {editing && <TaxForm tax={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={reload} />}
    </Card>
  );
}
function TaxForm({ tax, onClose, onDone }: { tax: Tax | null; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(tax?.name ?? ""), [rate, setRate] = useState(tax ? String(+(tax.rate * 100).toFixed(4)) : ""), [isDefault, setDefault] = useState(tax?.is_default ?? false), [active, setActive] = useState(tax?.active ?? true);
  const { busy, error, run } = useAction();
  return (
    <Modal open title={tax ? `Edit ${tax.name}` : "New tax rate"} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run(() => api(tax ? `/api/finance/tax-rates/${tax.id}` : "/api/finance/tax-rates", { method: tax ? "PUT" : "POST", json: { name, rate: Number(rate) / 100, isDefault, active } }), () => { onDone(); onClose(); }); }}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} required /></Field>
          <Field label="Rate (%)"><input className="input" type="number" min={0} max={99} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} required /></Field>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isDefault} onChange={(e) => setDefault(e.target.checked)} /> Default for new lines</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active</label>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy}>Save</button></div>
      </form>
    </Modal>
  );
}
