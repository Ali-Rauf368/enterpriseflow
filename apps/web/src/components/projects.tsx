"use client";
import clsx from "clsx";
import { money, pct } from "@/lib/format";

export interface ProjectRow {
  id: number; code: string; name: string; customer: string | null; manager: string | null; status: string; start_date: string | null; end_date: string | null; billable_rate: number;
  budget: number; hours: number; labor_cost?: number; expense_cost: number; billed: number; unbilled_hours: number; unbilled_amount: number; tasks: number; tasks_done: number; tasks_overdue: number;
}

export function BudgetBar({ spent, budget }: { spent: number; budget: number }) {
  const ratio = budget ? spent / budget : 0;
  return (
    <div>
      <div className="h-1.5 overflow-hidden rounded-full bg-raised"><div className={clsx("h-full rounded-full", ratio > 1 ? "bg-bad" : ratio > 0.85 ? "bg-warn" : "bg-accent")} style={{ width: `${Math.min(100, ratio * 100)}%` }} /></div>
      <div className="mt-1 flex justify-between text-[11px] text-muted"><span>{money(spent)} spent</span><span>{budget ? `${pct(ratio)} of ${money(budget)}` : "no budget"}</span></div>
    </div>
  );
}

