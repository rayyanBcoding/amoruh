"use client";

import { useEffect, useMemo, useState } from "react";
import type { Product } from "@/lib/types";
import { isProductGender, productGenderLabel } from "@/lib/product-gender";
import { BottleImage } from "@/components/BottleImage";
import { useLiveSession } from "@/context/LiveSessionContext";
import { getLiveNotesView, liveNotesOneLiner } from "@/lib/live-notes";

export function SearchPanel() {
  const { selectProduct, addToQueue } = useLiveSession();
  const [products, setProducts] = useState<Product[]>([]);
  const [query, setQuery] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/products")
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => setProducts(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, []);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.barcode.toLowerCase().includes(q)
      )
      .slice(0, 6);
  }, [products, query]);

  return (
    <div className="glass-panel rounded-2xl p-5">
      <h3 className="mb-3 font-display text-sm font-bold uppercase tracking-widest text-ld-muted">Search Product</h3>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search by name, brand, SKU, or barcode…"
        className="w-full rounded-xl border border-ld-border bg-ld-bg-elevated px-4 py-3 text-sm text-ld-white placeholder:text-ld-muted/60 outline-none focus:border-ld-purple focus:ring-4 focus:ring-ld-purple/15"
      />

      {results.length > 0 && (
        <div className="mt-3 space-y-2">
          {results.map((p) => (
            <div key={p.id} className="grid grid-cols-[32px_minmax(0,1fr)] items-start gap-x-2.5 gap-y-2 rounded-xl border border-ld-border bg-ld-bg-elevated p-2.5">
              <BottleImage src={p.image} alt={p.name} color={p.color} glow={false} className="h-8 w-8 shrink-0" />
              <div className="min-w-0 flex-1">
                <p title={p.name} className="line-clamp-2 break-words text-sm font-semibold leading-snug text-ld-white">{p.name}</p>
                <p className="break-words text-xs leading-snug text-ld-muted">
                  {[p.brand, p.concentration, p.size, p.condition].filter(Boolean).join(" · ")}
                </p>
                <p className="break-words text-[11px] text-ld-muted">
                  {isProductGender(p.gender) && <>{productGenderLabel(p.gender)} · </>}{p.inventory} in stock · {p.sku}
                </p>
                {liveNotesOneLiner(getLiveNotesView(p)) && (
                  <p className="truncate text-xs font-medium text-ld-cyan">{liveNotesOneLiner(getLiveNotesView(p))}</p>
                )}
              </div>
              <div className="col-start-2 flex flex-wrap gap-2">
                <button
                  disabled={busyId !== null}
                  onClick={async () => {
                    setBusyId(p.id);
                    await selectProduct(p.id);
                    setBusyId(null);
                    setQuery("");
                  }}
                  className="rounded-lg bg-ld-purple min-h-11 min-w-16 px-2 py-2 text-xs font-bold text-ld-white hover:brightness-105"
                >
                  Load Now
                </button>
                <button
                  disabled={busyId !== null}
                  onClick={async () => {
                    setBusyId(p.id);
                    await addToQueue(p.id);
                    setBusyId(null);
                    setQuery("");
                  }}
                  className="rounded-lg bg-ld-border/40 min-h-11 min-w-16 px-2 py-2 text-xs font-bold text-ld-muted hover:bg-ld-border/70 hover:text-ld-white"
                >
                  + Queue
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {query && results.length === 0 && <p className="mt-3 text-sm text-ld-muted">No products match &ldquo;{query}&rdquo;.</p>}
    </div>
  );
}
