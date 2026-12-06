"use client";
import clsx from "clsx";
import { X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "@/lib/api";

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

export function Card({ title, actions, children, className, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={clsx("card", className)}>
      {title && (
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 sm:px-5">
          <h2 className="text-sm font-semibold">{title}</h2>
          {actions}
        </header>
      )}
      <div className={clsx(pad && "card-pad")}>{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "ok" | "bad" | "warn" }) {
  return (
    <div className="card card-pad">
      <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className={clsx("mt-1 text-xs", tone === "ok" ? "text-ok" : tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "text-muted")}>{hint}</div>}
    </div>
  );
}

const TONES: Record<string, string> = {
  paid: "ok", received: "ok", approved: "ok", posted: "ok", active: "ok", accepted: "ok", converted: "ok", won: "ok", done: "ok", completed: "ok", qualified: "ok", present: "ok",
  partial: "info", issued: "info", sent: "info", in_progress: "info", running: "info", contacted: "info", new: "info", remote: "info",
  pending: "warn", pending_approval: "warn", on_leave: "warn", on_hold: "warn", half_day: "warn", leave: "warn",
  overdue: "bad", rejected: "bad", lost: "bad", blocked: "bad", failed: "bad", absent: "bad",
};
// Spelled out in full so Tailwind finds the class names
const TONE_CLASS: Record<string, string> = { ok: "bg-ok/15 text-ok", info: "bg-info/15 text-info", warn: "bg-warn/15 text-warn", bad: "bg-bad/15 text-bad", subtle: "bg-subtle/15 text-muted", accent: "bg-accent/15 text-accent" };
export function Badge({ children, tone }: { children: ReactNode; tone?: string }) {
  const t = tone ?? TONES[String(children)] ?? "subtle";
  return <span className={clsx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium capitalize", TONE_CLASS[t] ?? TONE_CLASS.subtle)}>{String(children).replaceAll("_", " ")}</span>;
}

export interface Column<T> { key: string; label: string; render?: (row: T) => ReactNode; align?: "right"; className?: string }
export function Table<T extends object>({ rows, columns, empty = "Nothing here yet.", onRow }: { rows: T[] | undefined; columns: Column<T>[]; empty?: string; onRow?: (r: T) => void }) {
  if (!rows) return <div className="p-6 text-sm text-muted">Loading…</div>;
  if (!rows.length) return <div className="p-6 text-sm text-muted">{empty}</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
            {columns.map((c) => <th key={c.key} className={clsx("px-4 py-2.5 font-medium", c.align === "right" && "text-right")}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={(r as { id?: number | string; code?: string }).id ?? (r as { code?: string }).code ?? i} className={clsx("table-row", onRow && "cursor-pointer")} onClick={onRow && (() => onRow(r))}>
              {columns.map((c) => (
                <td key={c.key} className={clsx("px-4 py-2.5", c.align === "right" && "text-right tabular-nums", c.className)}>
                  {c.render ? c.render(r) : String((r as Record<string, unknown>)[c.key] ?? "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="mb-4 flex gap-1 border-b border-line">
      {tabs.map((t) => (
        <button key={t.id} onClick={() => onChange(t.id)} className={clsx("-mb-px border-b-2 px-3 py-2 text-sm font-medium transition", value === t.id ? "border-accent text-fg" : "border-transparent text-muted hover:text-fg")}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({ title, open, onClose, children, wide }: { title: string; open: boolean; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-[8vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className={clsx("card w-full animate-fadeIn shadow-xl", wide ? "max-w-3xl" : "max-w-xl")}>
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="font-semibold">{title}</h2>
          <button className="btn-ghost p-1.5" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </header>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/** Runs an API action, surfacing its error message, and calls onDone after success. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(fn: () => Promise<unknown>, onDone?: () => void) {
    setBusy(true); setError(null);
    try { await fn(); onDone?.(); return true; }
    catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  }
  return { busy, error, setError, run };
}

export function ErrorNote({ error }: { error: string | null }) {
  return error ? <p role="alert" className="rounded-lg bg-bad/10 px-3 py-2 text-sm text-bad">{error}</p> : null;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="label">{label}</span>{children}</label>;
}

/** Small button that POSTs and reloads; for approve/receive/post style actions. */
export function ActionButton({ path, body, label, onDone, variant = "btn-secondary", confirm }: { path: string; body?: unknown; label: string; onDone: () => void; variant?: string; confirm?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className={clsx(variant, "px-2.5 py-1 text-xs")} disabled={busy}
      onClick={async (e) => {
        e.stopPropagation();
        if (confirm && !window.confirm(confirm)) return;
        setBusy(true);
        try { await api(path, { method: "POST", json: body ?? {} }); onDone(); }
        catch (err) { window.alert((err as Error).message); }
        finally { setBusy(false); }
      }}>
      {label}
    </button>
  );
}

export interface Approval { status: string; step?: number; history: { name: string; by: string; decision: string; comment?: string }[] }
/** Who has decided so far, e.g. "Manager approval ✓ manager@…". */
export function ApprovalTrail({ a }: { a: Approval | null }) {
  if (!a?.history?.length) return null;
  return (
    <div className="mt-0.5 space-y-0.5 text-[11px] text-muted">
      {a.history.map((h, i) => <div key={i}>{h.decision === "auto" ? "No approval needed" : `${h.name}: ${h.decision} by ${h.by.split("@")[0]}`}</div>)}
    </div>
  );
}

