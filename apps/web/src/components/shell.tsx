"use client";
import clsx from "clsx";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { BarChart3, Boxes, Building2, FileText, Landmark, LogOut, Menu, Moon, ShoppingCart, Sun, Users, Wallet } from "lucide-react";
import { api } from "@/lib/api";
import { SessionContext, type User } from "@/lib/session";

const NAV = [
  { section: "Insights", items: [{ href: "/", label: "Dashboard", icon: BarChart3 }] },
  { section: "Finance", items: [{ href: "/finance", label: "Invoices & customers", icon: FileText }, { href: "/finance/ledger", label: "Ledger & reports", icon: Landmark }] },
  { section: "Operations", items: [{ href: "/inventory", label: "Inventory", icon: Boxes }, { href: "/inventory/purchasing", label: "Purchasing", icon: ShoppingCart }] },
  { section: "People", items: [{ href: "/hr", label: "Employees & leave", icon: Users }, { href: "/hr/payroll", label: "Payroll", icon: Wallet, role: "manager" }] },
];

export function Shell({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [open, setOpen] = useState(false);
  const [dark, setDark] = useState(false);
  const path = usePathname();
  const router = useRouter();

  useEffect(() => { api<{ user: User }>("/api/auth/me").then((r) => setUser(r.user)).catch(() => {}); setDark(document.documentElement.classList.contains("dark")); }, []);
  useEffect(() => setOpen(false), [path]);

  const toggleTheme = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("ef-theme", next ? "dark" : "light");
    setDark(next);
  };
  const logout = async () => { await api("/api/auth/logout", { method: "POST" }); router.replace("/login"); };
  const isManager = user?.role === "manager" || user?.role === "admin";

  if (!user) return <div className="grid min-h-screen place-items-center text-sm text-muted">Loading…</div>;
  return (
    <SessionContext.Provider value={user}>
      <div className="min-h-screen lg:pl-64">
        <aside className={clsx("fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-panel transition-transform lg:translate-x-0", open ? "translate-x-0" : "-translate-x-full")}>
          <div className="flex items-center gap-2.5 px-5 py-5">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-accent text-white"><Building2 size={17} /></span>
            <div>
              <div className="font-semibold leading-tight">EnterpriseFlow</div>
              <div className="text-[11px] text-muted">ERP & Business Intelligence</div>
            </div>
          </div>
          <nav className="flex-1 space-y-5 overflow-y-auto px-3 py-2">
            {NAV.map((g) => (
              <div key={g.section}>
                <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">{g.section}</div>
                {g.items.filter((i) => !("role" in i) || isManager).map((i) => {
                  const active = i.href === "/" ? path === "/" : path === i.href;
                  return (
                    <Link key={i.href} href={i.href} className={clsx("flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition", active ? "bg-accent/10 font-medium text-accent" : "text-muted hover:bg-raised hover:text-fg")}>
                      <i.icon size={16} /> {i.label}
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="border-t border-line p-3">
            <div className="flex items-center gap-2.5 px-2 py-1.5">
              <span className="grid h-8 w-8 place-items-center rounded-full bg-raised text-xs font-semibold">{user.name.split(" ").map((p) => p[0]).join("")}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{user.name}</div>
                <div className="text-xs capitalize text-muted">{user.role}</div>
              </div>
              <button className="btn-ghost p-1.5" onClick={toggleTheme} aria-label="Toggle dark mode">{dark ? <Sun size={15} /> : <Moon size={15} />}</button>
              <button className="btn-ghost p-1.5" onClick={logout} aria-label="Sign out"><LogOut size={15} /></button>
            </div>
          </div>
        </aside>
        {open && <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setOpen(false)} />}
        <div className="sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-panel/90 px-4 py-3 backdrop-blur lg:hidden">
          <button className="btn-ghost p-1.5" onClick={() => setOpen(true)} aria-label="Open menu"><Menu size={18} /></button>
          <span className="font-semibold">EnterpriseFlow</span>
        </div>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </SessionContext.Provider>
  );
}
