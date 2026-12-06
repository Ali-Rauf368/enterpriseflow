"use client";
import { Building2 } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { api } from "@/lib/api";

const DEMO = [["admin", "Admin: everything, incl. members, roles, workflows and jobs"], ["manager", "Manager: approvals, CRM, projects, payroll drafts"], ["accountant", "Accountant (custom role): finance and expense approvals"], ["staff", "Staff: invoices, quotes, orders, time and leave"], ["viewer", "Viewer: read-only"]];

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get("next") || "/";
  const [email, setEmail] = useState("admin@enterpriseflow.dev");
  const [password, setPassword] = useState("enterpriseflow-demo");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await api("/api/auth/login", { method: "POST", json: { email, password } }); router.replace(next.startsWith("/") && !next.startsWith("//") ? next : "/"); }
    catch (err) { setError((err as Error).message); setBusy(false); }
  }

  return (
    <div className="grid min-h-screen place-items-center bg-bg p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex items-center justify-center gap-2.5">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-accent text-white"><Building2 size={20} /></span>
          <span className="text-xl font-semibold">EnterpriseFlow</span>
        </div>
        <form onSubmit={submit} className="card card-pad space-y-4">
          <div><label className="label" htmlFor="email">Email</label><input id="email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
          <div><label className="label" htmlFor="pw">Password</label><input id="pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></div>
          {error && <p role="alert" className="text-sm text-bad">{error}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>
        <div className="mt-4 rounded-xl border border-dashed border-line p-3 text-xs text-muted">
          <div className="mb-1.5 font-medium text-fg">Demo accounts (password enterpriseflow-demo)</div>
          {DEMO.map(([r, d]) => (
            <button key={r} type="button" className="block w-full rounded px-1 py-0.5 text-left hover:bg-raised" onClick={() => setEmail(`${r}@enterpriseflow.dev`)}>
              <span className="mono text-fg">{r}@</span> · {d}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>;
}
