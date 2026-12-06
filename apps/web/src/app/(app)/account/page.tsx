"use client";
import { useState } from "react";
import { api, useApi } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import { useUser } from "@/lib/session";
import { Badge, Card, ErrorNote, Field, PageHeader, Table, useAction } from "@/components/ui";

interface Session { id: string; ip: string | null; user_agent: string | null; created_at: string; last_seen_at: string; company: string; current: boolean }

export default function AccountPage() {
  const user = useUser();
  const { data, reload } = useApi<{ sessions: Session[] }>("/api/auth/sessions");
  const [current, setCurrent] = useState(""), [next, setNext] = useState("");
  const { busy, error, run } = useAction();
  const [saved, setSaved] = useState(false);
  return (
    <>
      <PageHeader title="Your account" subtitle={`${user?.name} · ${user?.email} · ${user?.roleName} in ${user?.companyName}`} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Active sessions" pad={false} className="lg:col-span-2">
          <Table rows={data?.sessions} columns={[
            { key: "user_agent", label: "Device", render: (s) => <><div className="max-w-xs truncate text-xs">{s.user_agent ?? "Unknown"}</div><div className="text-xs text-muted">{s.ip}</div></> },
            { key: "company", label: "Company" },
            { key: "last_seen_at", label: "Last active", render: (s) => <span className="text-muted">{ago(s.last_seen_at)}</span> },
            { key: "created_at", label: "Signed in", render: (s) => <span className="text-muted">{dateTime(s.created_at)}</span> },
            { key: "actions", label: "", align: "right", render: (s) => s.current ? <Badge tone="ok">this device</Badge> : <button className="btn-ghost px-2.5 py-1 text-xs text-bad" onClick={async () => { await api(`/api/auth/sessions/${s.id}`, { method: "DELETE" }); reload(); }}>Sign out</button> },
          ]} />
        </Card>
        <Card title="Change password">
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setSaved(false); run(() => api("/api/auth/password", { method: "POST", json: { current, next } }), () => { setSaved(true); setCurrent(""); setNext(""); reload(); }); }}>
            <Field label="Current password"><input className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></Field>
            <Field label="New password (10+ characters)"><input className="input" type="password" autoComplete="new-password" minLength={10} value={next} onChange={(e) => setNext(e.target.value)} required /></Field>
            <ErrorNote error={error} />
            {saved && <p className="text-sm text-ok">Password changed. Your other sessions were signed out.</p>}
            <button className="btn-primary w-full" disabled={busy}>Change password</button>
          </form>
        </Card>
      </div>
    </>
  );
}
