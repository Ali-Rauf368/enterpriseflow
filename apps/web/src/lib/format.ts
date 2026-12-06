const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2 });
const compact = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 });

export const money = (v: number | null | undefined, cents = false) => (v == null ? "—" : (cents ? usd2 : usd).format(v));
export const moneyShort = (v: number | null | undefined) => (v == null ? "—" : compact.format(v));
export const num = (v: number | null | undefined) => (v == null ? "—" : new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(v));
export const pct = (v: number | null | undefined, signed = false) => (v == null ? "—" : `${signed && v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);
export const date = (d: string | null | undefined) => (d ? new Date(d.length === 10 ? `${d}T00:00:00` : d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");
export const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString("en-US", { month: "short", year: "2-digit" });
export const today = () => new Date().toISOString().slice(0, 10);

export function ago(d: string | Date | null | undefined) {
  if (!d) return "—";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return date(new Date(d).toISOString());
}
export const dateTime = (d: string | null | undefined) => (d ? new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
export const label = (s: string) => s.replaceAll("_", " ").replace(/^\w/, (c) => c.toUpperCase());
