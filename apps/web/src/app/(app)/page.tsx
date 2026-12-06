"use client";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { useApi } from "@/lib/api";
import { money, moneyShort, num, pct } from "@/lib/format";
import { Card, PageHeader, Stat, Table } from "@/components/ui";
import { HBar, PnlChart } from "@/components/charts";

interface Overview {
  kpis: Record<string, number | null>;
  pnl: { month: string; revenue: number; expenses: number; profit: number }[];
  aging: { bucket: string; amount: number; invoices: number }[];
  lowStock: { id: number; sku: string; name: string; on_hand: number; reorder_level: number }[];
  headcount: { department: string; headcount: number; payroll: number }[];
  topCustomers: { id: number; name: string; revenue: number; invoices: number }[];
  topProducts: { id: number; sku: string; name: string; units: number; revenue: number; margin: number }[];
}

export default function Dashboard() {
  const { data, error } = useApi<Overview>("/api/bi/overview", { refreshMs: 60_000 });
  if (error) return <p className="text-bad">{error}</p>;
  if (!data) return <p className="text-sm text-muted">Loading dashboard…</p>;
  const k = data.kpis;
  const change = k.revenueChange;
  return (
    <>
      <PageHeader title="Business overview" subtitle="Live figures from the general ledger, inventory and HR" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Revenue this month" value={money(k.revenueThisMonth)} hint={change == null ? "No sales last month" : `${pct(change, true)} vs same days last month`} tone={change != null && change < 0 ? "warn" : "ok"} />
        <Stat label="Profit year to date" value={money(k.ytdProfit)} hint={`${pct(k.ytdMargin)} margin on ${moneyShort(k.ytdRevenue)} revenue`} tone={(k.ytdProfit ?? 0) < 0 ? "bad" : "ok"} />
        <Stat label="Cash" value={money(k.cash)} hint={`${money(k.payables)} owed to suppliers`} />
        <Stat label="Receivables" value={money(k.receivablesOpen)} hint={k.overdueInvoices ? `${money(k.receivablesOverdue)} overdue on ${k.overdueInvoices} invoices` : "Nothing overdue"} tone={k.overdueInvoices ? "bad" : "ok"} />
        <Stat label="Inventory value" value={money(k.inventoryValue)} hint={`${k.skus} SKUs at cost`} />
        <Stat label="Low stock" value={num(k.lowStockItems)} hint={k.lowStockItems ? "SKUs at or below reorder level" : "All SKUs above reorder level"} tone={k.lowStockItems ? "warn" : "ok"} />
        <Stat label="Headcount" value={num(k.headcount)} hint={`${data.headcount.length} departments`} />
        <Stat label="Annual payroll" value={moneyShort(k.annualPayroll)} hint={`${money((k.annualPayroll ?? 0) / 12)} per month`} />
        <Stat label="Sales pipeline" value={moneyShort(k.pipelineValue)} hint={`${moneyShort(k.pipelineWeighted)} weighted · ${k.winRate90 == null ? "no deals closed" : `${pct(k.winRate90)} win rate`} (90 days)`} />
        <Stat label="Active projects" value={num(k.activeProjects)} hint={k.overdueTasks ? `${k.overdueTasks} overdue tasks` : "No overdue tasks"} tone={k.overdueTasks ? "warn" : "ok"} />
        <Stat label="Pending approvals" value={num(k.pendingApprovals)} hint="Purchase orders, expenses and leave" tone={k.pendingApprovals ? "warn" : "ok"} />
        <Stat label="Sales tax owed" value={money(k.salesTaxOwed)} hint="Collected on invoices, not yet remitted" />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card title="Revenue, expenses & profit · last 12 months" className="lg:col-span-2"><PnlChart data={data.pnl} /></Card>
        <Card title="Receivables aging">
          <HBar data={data.aging} dataKey="amount" labelKey="bucket" tone="info" height={250} />
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card title="Top customers · 12 months" pad={false}>
          <Table rows={data.topCustomers} columns={[
            { key: "name", label: "Customer" },
            { key: "invoices", label: "Invoices", align: "right" },
            { key: "revenue", label: "Revenue", align: "right", render: (r) => money(r.revenue) },
          ]} />
        </Card>
        <Card title="Top products · 12 months" pad={false}>
          <Table rows={data.topProducts} columns={[
            { key: "name", label: "Product", render: (r) => <><div>{r.name}</div><div className="mono text-xs text-muted">{r.sku}</div></> },
            { key: "units", label: "Units", align: "right", render: (r) => num(r.units) },
            { key: "margin", label: "Margin", align: "right", render: (r) => <span title={`Revenue ${money(r.revenue)}`}>{money(r.margin)}</span> },
          ]} />
        </Card>
        <Card title={<span className="flex items-center gap-1.5">{data.lowStock.length > 0 && <AlertTriangle size={14} className="text-warn" />}Reorder soon</span>} actions={<Link href="/inventory/purchasing" className="text-xs text-accent hover:underline">Purchasing →</Link>} pad={false}>
          <Table rows={data.lowStock} empty="Every SKU is above its reorder level." columns={[
            { key: "name", label: "Product", render: (r) => <><div>{r.name}</div><div className="mono text-xs text-muted">{r.sku}</div></> },
            { key: "on_hand", label: "On hand", align: "right", render: (r) => <span className="text-warn">{num(r.on_hand)}</span> },
            { key: "reorder_level", label: "Reorder at", align: "right", render: (r) => num(r.reorder_level) },
          ]} />
        </Card>
      </div>

      <Card title="Headcount & payroll by department" className="mt-4">
        <HBar data={data.headcount} dataKey="payroll" labelKey="department" height={200} />
      </Card>
    </>
  );
}
