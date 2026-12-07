"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import type { previewManualRecovery } from "@/lib/live-manual-recovery";
type Preview = Awaited<ReturnType<typeof previewManualRecovery>>;
const TARGET = "12/06 (#129 SUN NIGHT)";
export default function ManualLiveRecovery() {
  const [data, setData] = useState<Preview | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [operator, setOperator] = useState(""),
    [reason, setReason] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [query, setQuery] = useState(""),
    [selected, setSelected] = useState(""),
    [price, setPrice] = useState(""),
    [product, setProduct] = useState(""),
    [search, setSearch] = useState(""),
    [stockConfirmed, setStockConfirmed] = useState(false);
  const pending = useRef<{ fingerprint: string; key: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/internal/live-manual-recovery", {
        cache: "no-store",
      });
      const body = await r.json();
      if (!r.ok) throw Error(body.error);
      setData(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Preview unavailable.");
    }
  }, []);
  useEffect(() => {
    Promise.resolve().then(() => void load());
  }, [load]);
  const run = async (action: "finalize" | "edit" | "cancel") => {
    if (!data) return;
    const row = data.sales.find((r) => r.sale.id === selected)?.sale;
    if (action !== "finalize" && !row) return;
    const body = {
      action,
      sessionId: data.session.id,
      operator,
      reason,
      ...(action === "finalize"
        ? { previewHash: data.previewHash, confirmationName: confirmation }
        : {
            saleId: row!.id,
            expectedVersion: row!.saleVersion,
            stockCorrectionConfirmed: stockConfirmed,
            ...(action === "edit"
              ? { newProductId: product, newPrice: Number(price) }
              : {}),
          }),
    };
    if (action === "edit" && !price.trim()) {
      setError("Enter a price.");
      return;
    }
    if (
      !window.confirm(
        action === "finalize"
          ? `Finalize ${data.totals.provisional} provisional sales in ${TARGET} as manual confirmed? No additional stock deduction. TikTok reconciliation will be disabled for this session.`
          : action === "cancel"
            ? `Cancel auction #${row!.liveOrderNumber} as an incorrect/extra/cancelled sale? Remove its revenue and return only its actual committed stock once. Keep the audit record.`
            : "Save this audited price/product correction? Product changes return original committed stock and consume replacement stock atomically.",
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const fingerprint = JSON.stringify(body);
      if (pending.current?.fingerprint !== fingerprint)
        pending.current = { fingerprint, key: crypto.randomUUID() };
      const response = await fetch("/api/internal/live-manual-recovery", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, idempotencyKey: pending.current.key }),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      pending.current = null;
      setSelected("");
      setReason("");
      setStockConfirmed(false);
      await load();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Action failed; refresh and retry safely.",
      );
    } finally {
      setBusy(false);
    }
  };
  const select = (id: string) => {
    const sale = data?.sales.find((r) => r.sale.id === id)?.sale;
    if (!sale) return;
    setSelected(id);
    setPrice(String(sale.price));
    setProduct(sale.productId);
    setSearch("");
    setStockConfirmed(false);
    setReason("");
  };
  const label = (id: string) => {
    const p = data?.products.find((p) => p.id === id);
    return p
      ? `${p.brand} ${p.name} · ${[p.concentration,p.size,p.condition,p.sku].filter(Boolean).join(" · ")}`
      : id;
  };
  const row = data?.sales.find((r) => r.sale.id === selected)?.sale;
  const choices = (data?.products ?? [])
    .filter(
      (p) =>
        p.id === product ||
        !search ||
        `${p.brand} ${p.name} ${p.sku} ${p.barcode}`
          .toLowerCase()
          .includes(search.toLowerCase()),
    )
    .slice(0, 30);
  const chosen = data?.products.find((p) => p.id === product);
  if (chosen && !choices.some((p) => p.id === chosen.id))
    choices.unshift(chosen);
  return (
    <main className="mx-auto max-w-6xl space-y-4 p-6 text-ld-white">
      <Link href="/golive/history" className="text-ld-cyan">
        ← LIVE history
      </Link>
      <h1 className="text-2xl font-bold">One-session manual recovery</h1>
      <p className="font-semibold">{TARGET}</p>
      <p>
        Only this ended LIVE is eligible. Other sessions and future provisional
        TikTok sessions are unchanged. Every correction requires an operator and
        reason. Cancel an extra sale; never delete its financial/stock history.
      </p>
      {error && (
        <p role="alert" className="text-ld-red">
          {error}
        </p>
      )}
      <button
        disabled={busy}
        onClick={() => {
          setError("");
          void load();
        }}
        className="rounded border border-ld-border p-2"
      >
        Refresh read-only preview
      </button>
      {!data ? (
        <p>Loading preview…</p>
      ) : (
        <>
          <section className="rounded border border-ld-border p-4">
            <p>
              {data.session.name} · {data.session.id} · {data.session.status}
            </p>
            <p>
              Started:{" "}
              {new Date(data.session.startedAt).toLocaleString("en-US", {
                timeZone: "America/New_York",
              })}{" "}
              (New York)
            </p>
            <p>
              {data.totals.entries} entries · {data.totals.provisional}{" "}
              provisional · {data.totals.confirmed} confirmed ·{" "}
              {data.totals.canceled} canceled
            </p>
            <p>
              Recorded revenue: ${data.totals.revenue.toFixed(2)} · Committed
              units: {data.totals.committedUnits} · Orders with unknown cost:{" "}
              {data.totals.missingCost}
            </p>
            <p>
              Known frozen cost: ${(data.totals.costOfGoods ?? 0).toFixed(2)} ·
              Gross profit on orders with known cost:{" "}
              {data.totals.knownGrossProfit == null
                ? "unknown"
                : `$${data.totals.knownGrossProfit.toFixed(2)}`}
            </p>
            {data.session.manualRecovery ? (
              <p className="text-ld-green">
                Manual conversion completed. Automatic TikTok reconciliation is
                disabled. Original numbers, conversion snapshots and subsequent
                corrections are retained.
              </p>
            ) : (
              <p>
                Preview only. Apply will finalize the existing reservations
                without any additional stock/lot deduction. All 217 current
                entries, including mistakes, will be confirmed first;
                cancel/correct mistakes below afterward.
              </p>
            )}
            {data.issues.length > 0 && (
              <ul className="text-ld-red">
                {data.issues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
            )}
          </section>
          <label className="block">
            Operator
            <input
              aria-label="Operator"
              className="ml-2 rounded border border-ld-border bg-ld-bg-elevated p-2"
              value={operator}
              onChange={(e) => setOperator(e.target.value)}
            />
          </label>
          <label className="block">
            Reason
            <textarea
              aria-label="Reason"
              maxLength={1000}
              className="mt-1 block w-full rounded border border-ld-border bg-ld-bg-elevated p-2"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          {!data.session.manualRecovery ? (
            <section className="space-y-2 rounded border border-ld-amber p-4">
              <label>
                Type the exact session name to authorize this one-session
                conversion
                <input
                  aria-label="Confirm session name"
                  className="mt-1 block w-full rounded border border-ld-border bg-ld-bg-elevated p-2"
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                />
              </label>
              <button
                disabled={
                  busy ||
                  data.issues.length > 0 ||
                  confirmation !== TARGET ||
                  !operator.trim() ||
                  !reason.trim()
                }
                onClick={() => void run("finalize")}
                className="rounded bg-ld-purple px-4 py-3 font-bold"
              >
                Finalize session as manual confirmed
              </button>
            </section>
          ) : (
            <>
              <input
                aria-label="Search recovered sales"
                placeholder="Search auction number, product or SKU…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full rounded border border-ld-border bg-ld-bg-elevated p-3"
              />
              {row && (
                <section className="space-y-3 rounded border border-ld-border p-4">
                  <h2 className="font-bold">
                    Correct auction #{row.liveOrderNumber} · {row.status}
                  </h2>
                  <p>
                    {label(row.productId)} · Qty {row.quantity} · Original
                    committed {row.provisional?.committedQuantity} · Frozen unit
                    cost{" "}
                    {row.landedCostAtSale === null
                      ? "unknown"
                      : `$${row.landedCostAtSale}`}
                  </p>
                  <label className="block">
                    Winning total $
                    <input
                      aria-label="Winning total"
                      type="number"
                      min="0"
                      step="0.01"
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                      className="ml-2 rounded border border-ld-border bg-ld-bg-elevated p-2"
                    />
                  </label>
                  <input
                    aria-label="Find replacement product"
                    placeholder="Find replacement by name, brand, SKU or barcode"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full rounded border border-ld-border bg-ld-bg-elevated p-2"
                  />
                  <select
                    aria-label="Replacement product"
                    value={product}
                    onChange={(e) => setProduct(e.target.value)}
                    className="w-full rounded border border-ld-border bg-ld-bg-elevated p-2"
                  >
                    {choices.map((p) => (
                      <option key={p.id} value={p.id}>
                        {label(p.id)} · {p.inventory} available
                      </option>
                    ))}
                  </select>
                  <label className="block">
                    <input
                      type="checkbox"
                      checked={stockConfirmed}
                      onChange={(e) => setStockConfirmed(e.target.checked)}
                    />{" "}
                    I verified the original committed units were not actually
                    sold/shipped, or are in hand and sellable, so restoring
                    their stock is correct.
                  </label>
                  <div className="flex gap-3">
                    <button
                      disabled={
                        busy ||
                        row.status !== "completed" ||
                        !operator.trim() ||
                        !reason.trim() ||
                        (product !== row.productId && !stockConfirmed)
                      }
                      onClick={() => void run("edit")}
                      className="rounded bg-ld-purple px-4 py-3"
                    >
                      Save correction
                    </button>
                    <button
                      disabled={
                        busy ||
                        row.status !== "completed" ||
                        !stockConfirmed ||
                        !operator.trim() ||
                        !reason.trim()
                      }
                      onClick={() => void run("cancel")}
                      className="rounded border border-ld-red px-4 py-3 text-ld-red"
                    >
                      Cancel / accidental extra sale
                    </button>
                  </div>
                  <p className="text-sm text-ld-muted">
                    Quantity and auction number stay unchanged. Wrong product:
                    original committed stock returns; replacement stock and FIFO
                    cost are captured. Price-only edits move no stock.
                  </p>
                </section>
              )}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr>
                      <th>Auction</th>
                      <th>Product</th>
                      <th>Qty</th>
                      <th>Price</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.sales
                      .filter(
                        (r) =>
                          !query ||
                          `${r.sale.liveOrderNumber} ${label(r.sale.productId)}`
                            .toLowerCase()
                            .includes(query.toLowerCase()),
                      )
                      .sort(
                        (a, b) =>
                          (a.sale.liveOrderNumber ?? 0) -
                          (b.sale.liveOrderNumber ?? 0),
                      )
                      .map((r) => (
                        <tr
                          key={r.sale.id}
                          className="border-t border-ld-border"
                        >
                          <td className="p-2">#{r.sale.liveOrderNumber}</td>
                          <td className="p-2">
                            {label(r.sale.productId)}
                            <br />
                            <small>{r.sale.id}</small>
                          </td>
                          <td>{r.sale.quantity}</td>
                          <td>${r.sale.price.toFixed(2)}</td>
                          <td>{r.sale.status}</td>
                          <td>
                            <button
                              disabled={busy || r.sale.status !== "completed"}
                              onClick={() => select(r.sale.id)}
                              className="p-3 text-ld-cyan underline"
                            >
                              Correct / cancel
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </main>
  );
}
