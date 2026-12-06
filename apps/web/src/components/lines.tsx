"use client";
import { Plus, Trash2 } from "lucide-react";
import { useApi } from "@/lib/api";
import { money, num } from "@/lib/format";

export interface Product { id: number; sku: string; name: string; unit_price: number; unit_cost: number; on_hand: number; available: number; reorder_level: number; by_warehouse: Record<string, number>; reserved_by_warehouse: Record<string, number> }
export interface TaxRate { id: number; name: string; rate: number; is_default: boolean; active: boolean }
/** "" = company default tax, "none" = no tax, otherwise a tax rate id */
export type Line = { productId: string; description: string; quantity: string; unitPrice: string; tax: string };
export const blankLine: Line = { productId: "", description: "", quantity: "1", unitPrice: "", tax: "" };

export function useCatalog() {
  const products = useApi<{ products: Product[] }>("/api/inventory/products").data?.products ?? [];
  const taxRates = useApi<{ taxRates: TaxRate[] }>("/api/finance/tax-rates").data?.taxRates ?? [];
  const warehouses = useApi<{ warehouses: { id: number; code: string; name: string }[] }>("/api/inventory/warehouses").data?.warehouses ?? [];
  return { products, taxRates, warehouses };
}

/** Totals exactly as the server computes them: tax per line, rounded to cents. */
export function totals(lines: Line[], products: Product[], taxRates: TaxRate[]) {
  const def = taxRates.find((t) => t.is_default && t.active);
  let subtotal = 0, tax = 0;
  for (const l of lines) {
    const price = l.unitPrice !== "" ? Number(l.unitPrice) : products.find((p) => String(p.id) === l.productId)?.unit_price ?? 0;
    const net = Math.round(Number(l.quantity || 0) * price * 100) / 100;
    const rate = l.tax === "none" ? 0 : l.tax ? taxRates.find((t) => String(t.id) === l.tax)?.rate ?? 0 : def?.rate ?? 0;
    subtotal += net; tax += Math.round(net * rate * 100) / 100;
  }
  return { subtotal, tax, total: subtotal + tax };
}

export const toPayload = (lines: Line[]) => lines.map((l) => ({
  productId: l.productId ? Number(l.productId) : undefined, description: l.description || undefined, quantity: Number(l.quantity),
  unitPrice: l.unitPrice !== "" ? Number(l.unitPrice) : undefined, taxRateId: l.tax === "none" ? null : l.tax ? Number(l.tax) : undefined,
}));

export function LineItems({ lines, setLines, warehouseCode, products, taxRates }: { lines: Line[]; setLines: (l: Line[]) => void; warehouseCode?: string; products: Product[]; taxRates: TaxRate[] }) {
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const avail = (p: Product) => warehouseCode ? (p.by_warehouse[warehouseCode] ?? 0) - (p.reserved_by_warehouse[warehouseCode] ?? 0) : p.available;
  const { subtotal, tax, total } = totals(lines, products, taxRates);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[1fr_64px_84px_96px_auto] gap-2 text-xs text-muted"><span>Item</span><span>Qty</span><span>Unit price</span><span>Tax</span><span /></div>
      {lines.map((l, i) => {
        const p = products.find((x) => String(x.id) === l.productId);
        return (
          <div key={i} className="grid grid-cols-[1fr_64px_84px_96px_auto] items-start gap-2">
            <div className="space-y-1">
              <select className="input" aria-label="Product" value={l.productId} onChange={(e) => set(i, { productId: e.target.value, unitPrice: "" })}>
                <option value="">Service / other…</option>
                {products.map((x) => <option key={x.id} value={x.id}>{x.sku} · {x.name} ({num(avail(x))} available)</option>)}
              </select>
              {!l.productId && <input className="input" placeholder="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} required />}
              {p && Number(l.quantity) > avail(p) && <p className="text-xs text-bad">Only {num(avail(p))} available here</p>}
            </div>
            <input className="input" type="number" min={0.001} step="any" aria-label="Quantity" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} required />
            <input className="input" type="number" min={0} step="0.01" aria-label="Unit price" placeholder={p ? String(p.unit_price) : "Price"} value={l.unitPrice} onChange={(e) => set(i, { unitPrice: e.target.value })} required={!l.productId} />
            <select className="input" aria-label="Tax" value={l.tax} onChange={(e) => set(i, { tax: e.target.value })}>
              <option value="">Default</option><option value="none">No tax</option>
              {taxRates.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>{t.name} {(t.rate * 100).toFixed(1)}%</option>)}
            </select>
            <button type="button" className="btn-ghost p-2" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}><Trash2 size={15} /></button>
          </div>
        );
      })}
      <button type="button" className="btn-ghost text-xs" onClick={() => setLines([...lines, { ...blankLine }])}><Plus size={14} /> Add line</button>
      <div className="ml-auto w-56 space-y-0.5 border-t border-line pt-2 text-sm tabular-nums">
        <div className="flex justify-between text-muted"><span>Subtotal</span><span>{money(subtotal, true)}</span></div>
        <div className="flex justify-between text-muted"><span>Tax</span><span>{money(tax, true)}</span></div>
        <div className="flex justify-between text-base font-semibold"><span>Total</span><span>{money(total, true)}</span></div>
      </div>
    </div>
  );
}

/** Read-only item table for a saved invoice or quotation. */
export function ItemsTable({ items, subtotal, tax, total, paid }: { items: { id: number; description: string; quantity: number; unit_price: number; tax_rate: number }[]; subtotal: number; tax: number; total: number; paid?: number }) {
  return (
    <table className="w-full text-sm">
      <thead><tr className="border-b border-line text-left text-xs text-muted"><th className="py-1.5 font-medium">Item</th><th className="py-1.5 text-right font-medium">Qty × price</th><th className="py-1.5 text-right font-medium">Tax</th><th className="py-1.5 text-right font-medium">Amount</th></tr></thead>
      <tbody>
        {items.map((l) => (
          <tr key={l.id} className="border-b border-line/60"><td className="py-1.5">{l.description}</td><td className="py-1.5 text-right text-muted">{num(l.quantity)} × {money(l.unit_price, true)}</td><td className="py-1.5 text-right text-muted">{(l.tax_rate * 100).toFixed(1)}%</td><td className="py-1.5 text-right tabular-nums">{money(l.quantity * l.unit_price, true)}</td></tr>
        ))}
        <tr><td colSpan={3} className="pt-2 text-right text-muted">Subtotal</td><td className="pt-2 text-right tabular-nums">{money(subtotal, true)}</td></tr>
        <tr><td colSpan={3} className="text-right text-muted">Tax</td><td className="text-right tabular-nums">{money(tax, true)}</td></tr>
        <tr><td colSpan={3} className="text-right font-medium">Total</td><td className="text-right font-semibold tabular-nums">{money(total, true)}</td></tr>
        {paid != null && <>
          <tr><td colSpan={3} className="text-right text-muted">Paid</td><td className="text-right tabular-nums">{money(paid, true)}</td></tr>
          <tr><td colSpan={3} className="text-right font-medium">Balance due</td><td className="text-right font-semibold tabular-nums">{money(total - paid, true)}</td></tr>
        </>}
      </tbody>
    </table>
  );
}
