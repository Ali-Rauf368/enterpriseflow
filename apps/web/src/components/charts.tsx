"use client";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { money, moneyShort, monthLabel } from "@/lib/format";

const color = (v: string) => `rgb(var(--${v}))`;
const axis = { stroke: color("subtle"), fontSize: 11, tickLine: false, axisLine: false };
const tooltip = { contentStyle: { background: color("panel"), border: `1px solid ${color("line")}`, borderRadius: 8, fontSize: 12 }, labelStyle: { color: color("fg") } };

export function PnlChart({ data }: { data: { month: string; revenue: number; expenses: number; profit: number }[] }) {
  return (
    <ResponsiveContainer width="100%" height={280}>
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id="rev" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color("accent")} stopOpacity={0.3} /><stop offset="100%" stopColor={color("accent")} stopOpacity={0} /></linearGradient>
        </defs>
        <CartesianGrid stroke={color("line")} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="month" tickFormatter={monthLabel} {...axis} />
        <YAxis tickFormatter={moneyShort} width={60} {...axis} />
        <Tooltip {...tooltip} labelFormatter={monthLabel} formatter={(v: number) => money(v)} />
        <Legend wrapperStyle={{ fontSize: 12 }} iconType="circle" iconSize={8} />
        <Area type="monotone" dataKey="revenue" name="Revenue" stroke={color("accent")} strokeWidth={2} fill="url(#rev)" />
        <Area type="monotone" dataKey="expenses" name="Expenses" stroke={color("warn")} strokeWidth={2} fill="transparent" />
        <Area type="monotone" dataKey="profit" name="Profit" stroke={color("info")} strokeWidth={1.5} strokeDasharray="4 3" fill="transparent" />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function HBar({ data, dataKey, labelKey, format = money, tone = "accent", height = 220 }: { data: Record<string, unknown>[]; dataKey: string; labelKey: string; format?: (v: number) => string; tone?: string; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout="vertical" margin={{ top: 0, right: 12, left: 0, bottom: 0 }}>
        <CartesianGrid stroke={color("line")} strokeDasharray="3 3" horizontal={false} />
        <XAxis type="number" tickFormatter={(v) => (format === money ? moneyShort(v) : String(v))} {...axis} />
        <YAxis type="category" dataKey={labelKey} width={120} {...axis} />
        <Tooltip {...tooltip} cursor={{ fill: color("raised") }} formatter={(v: number) => format(v)} />
        <Bar dataKey={dataKey} fill={color(tone)} radius={[0, 4, 4, 0]} barSize={16} />
      </BarChart>
    </ResponsiveContainer>
  );
}
