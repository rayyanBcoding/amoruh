"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Product } from "@/lib/types";
import {
  findFragrances,
  withCurrentFinderProduct,
} from "@/lib/fragrance-finder";
import { useLiveSession } from "@/context/LiveSessionContext";
import { getLiveNotesView, liveNotesOneLiner } from "@/lib/live-notes";

const chips = [
  "Vanilla",
  "Fresh",
  "Oud",
  "Sweet",
  "Women",
  "Men",
  "Date Night",
  "Summer",
];
export function AskAmoruhPanel({ catalog }: { catalog?: Product[] }) {
  const { data, selectProduct, addToQueue, ledgerVersion } = useLiveSession();
  const [products, setProducts] = useState<Product[]>([]),
    [query, setQuery] = useState(""),
    [submitted, setSubmitted] = useState("");
  const [inStockOnly, setInStockOnly] = useState(true),
    [error, setError] = useState(""),
    [catalogError, setCatalogError] = useState(""),
    [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const sequence = useRef(0),
    pending = useRef(false);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const response = await fetch("/api/products", { cache: "no-store" });
      if (!response.ok)
        throw Error("Catalog unavailable. Refresh to check available stock.");
      const rows: Product[] = await response.json();
      if (!Array.isArray(rows)) throw Error("Invalid catalog response.");
      if (request === sequence.current) {
        setProducts(rows);
        setReady(true);
        setCatalogError("");
      }
      return rows;
    } catch (e) {
      if (request === sequence.current) {
        setProducts([]);
        setReady(false);
        setCatalogError(
          e instanceof Error ? e.message : "Could not check stock.",
        );
      }
      return null;
    }
  }, []);
  // Reuse the app's existing SSE catalog rather than add steady full-catalog polling.
  useEffect(() => {
    if (!catalog) return;
    let disposed = false;
    Promise.resolve().then(() => {
      if (disposed) return;
      sequence.current += 1;
      setProducts(catalog);
      setReady(true);
      setCatalogError("");
    });
    return () => {
      disposed = true;
    };
  }, [catalog]);
  const invalidateRefresh = useCallback(() => {
    sequence.current += 1;
  }, []);
  const hasCatalog = !!catalog;
  useEffect(() => {
    let disposed = false,
      polling = false;
    const update = () => {
      if (!disposed && !pending.current && !polling) {
        polling = true;
        void refresh().finally(() => {
          polling = false;
        });
      }
    };
    Promise.resolve().then(update);
    const timer = hasCatalog ? undefined : setInterval(update, 20000);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      disposed = true;
      invalidateRefresh();
      clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [refresh, ledgerVersion, invalidateRefresh, hasCatalog]);
  // A newly refreshed current-card snapshot updates the same search document.
  // Do not re-overlay old card inventory after a newer no-store catalog check.
  useEffect(() => {
    if (!data?.currentProduct) return;
    const product = data.currentProduct,
      available = data.inventoryAvailability?.available;
    Promise.resolve().then(() =>
      setProducts((rows) => [
        ...withCurrentFinderProduct(rows, product, available),
      ]),
    );
  }, [data?.currentProduct, data?.inventoryAvailability?.available]);
  const response = useMemo(
    () =>
      findFragrances(products, submitted, {
        inStockOnly,
        offset: page * 10,
        preferredProductId: data?.currentProduct?.id,
      }),
    [products, submitted, inStockOnly, page, data?.currentProduct?.id],
  );
  const run = (value: string) => {
    setPage(0);
    void refresh();
    setQuery(value);
    setSubmitted(value.trim().slice(0, 300));
  };
  const choose = async (productId: string, queue: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      // Re-read AVAILABLE immediately before staging/queuing. Search never writes;
      // existing context actions remain responsible for test/real mode routing.
      const latest = await refresh();
      if (!latest) return;
      const p = latest.find((x) => x.id === productId);
      if (
        !p ||
        p.inventory <= 0 ||
        p.status === "archived" ||
        p.status === "draft"
      ) {
        setError("This item is no longer available. Choose another result.");
        return;
      }
      const result = await (queue
        ? addToQueue(productId)
        : selectProduct(productId));
      if (!result.ok)
        setError(result.error ?? "Could not load this product. Try again.");
    } catch {
      setError("Could not load this product. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <section aria-label="Ask AMORUH" className="glass-panel rounded-2xl p-5">
      <h3 className="mb-2 font-display text-sm font-bold uppercase tracking-widest text-ld-muted">
        Ask AMORUH
      </h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(query);
        }}
        className="flex gap-2"
      >
        <input
          aria-label="Ask AMORUH fragrance request"
          maxLength={300}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="vanilla, fresh men, sweet women, oud under $40..."
          className="min-w-0 flex-1 rounded-xl border border-ld-border bg-ld-bg-elevated px-3 py-3 text-sm text-ld-white outline-none focus:border-ld-purple"
        />
        <button
          type="submit"
          className="min-h-11 rounded-lg bg-ld-purple px-3 py-2 text-xs font-bold text-ld-white"
        >
          Search
        </button>
      </form>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {chips.map((chip) => (
          <button
            key={chip}
            type="button"
            onClick={() => run(chip)}
            className="min-h-9 rounded-lg border border-ld-border px-2 text-xs text-ld-muted"
          >
            {chip}
          </button>
        ))}
      </div>
      <label className="mt-3 flex items-center gap-2 text-xs text-ld-muted">
        <input
          type="checkbox"
          checked={inStockOnly}
          onChange={(e) => {
            setPage(0);
            setInStockOnly(e.target.checked);
          }}
        />
        In stock only
      </label>
      <p className="mt-1 text-[11px] text-ld-muted">
        Available stock after reservations. LIVE winning prices vary.
      </p>
      {(error || catalogError) && (
        <p role="alert" className="mt-2 text-sm text-ld-red">
          {catalogError || error}{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setError("");
              void refresh();
            }}
            className="underline"
          >
            Refresh catalog
          </button>
        </p>
      )}
      {submitted && (
        <div aria-live="polite" className="mt-3">
          <p className="text-xs text-ld-muted">Results for “{submitted}”</p>
          {response.messages.map((message) => (
            <p key={message} className="mt-1 text-xs text-ld-muted">
              {message}
            </p>
          ))}
          {response.reference && (
            <p className="mt-1 text-xs text-ld-muted">
              Comparing local notes with {response.reference}
            </p>
          )}
          {!ready && !catalogError && (
            <p className="text-xs text-ld-muted">Loading catalog…</p>
          )}
          {ready && response.results.length === 0 && (
            <p className="mt-2 text-sm text-ld-muted">
              No available catalog matches. Try fewer requirements or another
              note.
            </p>
          )}
          {response.totalMatches > 0 && (
            <p className="mt-1 text-xs text-ld-muted">
              Showing {response.offset + 1}–
              {response.offset + response.results.length} of{" "}
              {response.totalMatches} matches
            </p>
          )}
          <div className="mt-2 space-y-2">
            {response.results.map(({ product: p, reasons, reviewNotes }) => (
              <article
                key={p.id}
                className="rounded-xl border border-ld-border bg-ld-bg-elevated p-3"
              >
                <p
                  title={p.brand + " " + p.name}
                  className="line-clamp-2 break-words text-sm font-semibold leading-snug text-ld-white"
                >
                  {p.name}
                </p>
                <p className="break-words text-xs text-ld-muted">
                  {[p.brand, p.concentration, p.size, p.condition]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <p className="mt-1 text-xs text-ld-cyan">
                  Matches: {reasons.join(" · ")}
                </p>
                <p className="text-xs text-ld-muted">
                  Stock: {p.inventory} available
                </p>
                {getLiveNotesView(p) && (
                  <p className="line-clamp-2 text-xs text-ld-muted">
                    {[
                      liveNotesOneLiner(getLiveNotesView(p)),
                      getLiveNotesView(p)?.bestFor,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
                {reviewNotes && (
                  <p className="text-[11px] text-ld-muted">
                    Draft notes — check before quoting.
                  </p>
                )}
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={busy || p.inventory <= 0}
                    onClick={() => void choose(p.id, false)}
                    className="min-h-11 min-w-16 rounded-lg bg-ld-purple px-2 py-2 text-xs font-bold text-ld-white disabled:opacity-50"
                  >
                    Load Now
                  </button>
                  <button
                    type="button"
                    disabled={busy || p.inventory <= 0}
                    onClick={() => void choose(p.id, true)}
                    className="min-h-11 min-w-16 rounded-lg bg-ld-border/40 px-2 py-2 text-xs font-bold text-ld-muted disabled:opacity-50"
                  >
                    + Queue
                  </button>
                </div>
              </article>
            ))}
          </div>
          {response.totalMatches > 10 && (
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={response.offset === 0}
                onClick={() =>
                  setPage(Math.max(0, Math.floor(response.offset / 10) - 1))
                }
                className="min-h-11 rounded-lg border border-ld-border px-3 text-xs text-ld-muted"
              >
                Previous matches
              </button>
              <button
                type="button"
                disabled={
                  response.offset + response.results.length >=
                  response.totalMatches
                }
                onClick={() => setPage(Math.floor(response.offset / 10) + 1)}
                className="min-h-11 rounded-lg border border-ld-border px-3 text-xs text-ld-muted"
              >
                More matches
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
