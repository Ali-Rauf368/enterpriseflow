"use client";
import clsx from "clsx";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BarChart3, Bell, Boxes, Building2, Check, CheckSquare, ChevronsUpDown, FileText, FolderKanban, Handshake, Landmark, LogOut, Menu, Moon, Receipt, Settings, ShoppingCart, Sun, Users, Wallet } from "lucide-react";
import { api, useApi } from "@/lib/api";
import { SessionContext, type Membership, type User } from "@/lib/session";
import { ago } from "@/lib/format";

type Item = { href: string; label: string; icon: typeof BarChart3; perm: string };
const NAV: { section: string; items: Item[] }[] = [
  { section: "Insights", items: [{ href: "/", label: "Dashboard", icon: BarChart3, perm: "bi.read" }, { href: "/approvals", label: "Approvals", icon: CheckSquare, perm: "" }] },
  { section: "Sales", items: [{ href: "/crm", label: "Pipeline & leads", icon: Handshake, perm: "crm.read" }, { href: "/crm/quotations", label: "Quotations", icon: FileText, perm: "crm.read" }, { href: "/crm/customers", label: "Customers", icon: Building2, perm: "crm.read" }] },
  { section: "Finance", items: [{ href: "/finance", label: "Invoices", icon: FileText, perm: "finance.read" }, { href: "/finance/expenses", label: "Expenses", icon: Receipt, perm: "finance.read" }, { href: "/finance/ledger", label: "Ledger & reports", icon: Landmark, perm: "finance.read" }] },
  { section: "Operations", items: [{ href: "/inventory", label: "Inventory", icon: Boxes, perm: "inventory.read" }, { href: "/inventory/purchasing", label: "Purchasing", icon: ShoppingCart, perm: "inventory.read" }, { href: "/projects", label: "Projects", icon: FolderKanban, perm: "projects.read" }] },
  { section: "People", items: [{ href: "/hr", label: "Employees & attendance", icon: Users, perm: "hr.read" }, { href: "/hr/payroll", label: "Payroll", icon: Wallet, perm: "payroll.manage" }] },
  { section: "System", items: [{ href: "/admin", label: "Administration", icon: Settings, perm: "admin.users" }] },
];

export function Shell({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<{ user: User; companies: Membership[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const path = usePathname();
  const router = useRouter();

  useEffect(() => { api("/api/auth/me").then(setSession).catch(() => {}); setDark(document.documentElement.classList.contains("dark")); }, []);
  useEffect(() => setOpen(false), [path]);

  const toggleTheme = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("ef-theme", next ? "dark" : "light");
    setDark(next);
  };
  const logout = async () => { await api("/api/auth/logout", { method: "POST" }); router.replace("/login"); };

  if (!session) return <div className="grid min-h-screen place-items-center text-sm text-muted">Loading…</div>;
  const { user } = session;
  const allowed = (i: Item) => !i.perm || user.permissions.includes(i.perm);
  return (
    <SessionContext.Provider value={session}>
      <div className="min-h-screen lg:pl-64">
        <aside className={clsx("fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-panel transition-transform lg:translate-x-0", open ? "translate-x-0" : "-translate-x-full")}>
          <div className="flex items-center gap-2.5 px-5 pb-3 pt-5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent text-white"><Building2 size={17} /></span>
            <div>
              <div className="font-semibold leading-tight">EnterpriseFlow</div>
              <div className="text-[11px] text-muted">ERP & Business Intelligence</div>
            </div>
          </div>
          <CompanySwitcher user={user} companies={session.companies} />
          <nav className="flex-1 space-y-4 overflow-y-auto px-3 py-3">
            {NAV.map((g) => {
              const items = g.items.filter(allowed);
              if (!items.length) return null;
              return (
                <div key={g.section}>
                  <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-subtle">{g.section}</div>
                  {items.map((i) => {
                    const active = i.href === "/" ? path === "/" : path === i.href || (path.startsWith(`${i.href}/`) && !items.some((o) => o.href !== i.href && path.startsWith(o.href) && o.href.length > i.href.length));
                    return (
                      <Link key={i.href} href={i.href} className={clsx("flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition", active ? "bg-accent/10 font-medium text-accent" : "text-muted hover:bg-raised hover:text-fg")}>
                        <i.icon size={16} /> <span className="flex-1">{i.label}</span>
                        {i.href === "/approvals" && <ApprovalCount />}
                      </Link>
                    );
                  })}
                </div>
              );
            })}
          </nav>
          <div className="border-t border-line p-3">
            <div className="flex items-center gap-2 px-1 py-1">
              <Link href="/account" className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1 py-0.5 hover:bg-raised" title="Account & sessions">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-raised text-xs font-semibold">{user.name.split(" ").map((p) => p[0]).join("")}</span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{user.name}</div>
                  <div className="truncate text-xs text-muted">{user.roleName}</div>
                </div>
              </Link>
              <button className="btn-ghost p-1.5" onClick={toggleTheme} aria-label="Toggle dark mode">{dark ? <Sun size={15} /> : <Moon size={15} />}</button>
              <button className="btn-ghost p-1.5" onClick={logout} aria-label="Sign out"><LogOut size={15} /></button>
            </div>
          </div>
        </aside>
        {open && <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setOpen(false)} />}
        <header className="sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-panel/90 px-4 py-2.5 backdrop-blur lg:px-8">
          <button className="btn-ghost p-1.5 lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><Menu size={18} /></button>
          <span className="font-medium lg:hidden">EnterpriseFlow</span>
          <span className="hidden text-sm text-muted lg:inline">{user.companyName}</span>
          <div className="flex-1" />
          <Notifications />
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </SessionContext.Provider>
  );
}

function CompanySwitcher({ user, companies }: { user: User; companies: Membership[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  async function pick(id: number) {
    if (id === user.companyId) return setOpen(false);
    await api("/api/auth/switch-company", { method: "POST", json: { companyId: id } });
    window.location.href = "/"; // reload everything in the new company's context
  }
  return (
    <div ref={ref} className="relative px-3">
      <button className="flex w-full items-center gap-2 rounded-lg border border-line bg-raised px-3 py-2 text-left text-sm hover:border-accent/50" onClick={() => setOpen(!open)} disabled={companies.length < 2} aria-haspopup="listbox">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{user.companyName}</div>
          <div className="truncate text-[11px] text-muted">{companies.find((c) => c.id === user.companyId)?.tenant}</div>
        </div>
        {companies.length > 1 && <ChevronsUpDown size={14} className="text-muted" />}
      </button>
      {open && (
        <div role="listbox" className="absolute inset-x-3 top-full z-50 mt-1 animate-fadeIn rounded-lg border border-line bg-panel p-1 shadow-lg">
          {companies.map((c) => (
            <button key={c.id} role="option" aria-selected={c.id === user.companyId} onClick={() => pick(c.id)} className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm hover:bg-raised">
              <div className="min-w-0 flex-1"><div className="truncate">{c.name}</div><div className="text-[11px] text-muted">{c.role_name}</div></div>
              {c.id === user.companyId && <Check size={14} className="text-accent" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ApprovalCount() {
  const { data } = useApi<{ approvals: unknown[] }>("/api/approvals?scope=mine", { refreshMs: 60_000 });
  const n = data?.approvals.length ?? 0;
  return n ? <span className="rounded-full bg-warn/20 px-1.5 text-[11px] font-semibold text-warn">{n}</span> : null;
}

interface Note { id: number; kind: string; title: string; body: string; link: string | null; read_at: string | null; created_at: string }
function Notifications() {
  const { data, reload } = useApi<{ notifications: Note[]; unread: number }>("/api/notifications", { refreshMs: 30_000 });
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const markAll = async () => { await api("/api/notifications/read", { method: "POST", json: {} }); reload(); };
  const openNote = async (n: Note) => {
    if (!n.read_at) await api("/api/notifications/read", { method: "POST", json: { ids: [n.id] } });
    setOpen(false); reload();
    if (n.link) window.location.href = n.link;
  };
  return (
    <div ref={ref} className="relative">
      <button className="btn-ghost relative p-2" onClick={() => setOpen(!open)} aria-label={`Notifications${data?.unread ? `, ${data.unread} unread` : ""}`}>
        <Bell size={17} />
        {!!data?.unread && <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-bad px-1 text-[10px] font-semibold text-white">{data.unread > 99 ? "99+" : data.unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-1 w-[22rem] animate-fadeIn rounded-xl border border-line bg-panel shadow-xl">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <span className="text-sm font-semibold">Notifications</span>
            {!!data?.unread && <button className="text-xs text-accent hover:underline" onClick={markAll}>Mark all read</button>}
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {!data?.notifications.length ? <p className="p-4 text-sm text-muted">You're all caught up.</p> : data.notifications.map((n) => (
              <button key={n.id} onClick={() => openNote(n)} className={clsx("block w-full border-b border-line/60 px-4 py-2.5 text-left last:border-0 hover:bg-raised", !n.read_at && "bg-accent/5")}>
                <div className="flex items-start gap-2">
                  {!n.read_at && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" />}
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{n.title}</div>
                    {n.body && <div className="mt-0.5 whitespace-pre-line text-xs text-muted">{n.body}</div>}
                    <div className="mt-0.5 text-[11px] text-subtle">{ago(n.created_at)}</div>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
