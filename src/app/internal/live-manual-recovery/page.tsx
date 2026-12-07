"use client";
import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import { RECOVERY_NAME } from "@/lib/manual-recovery-scope";
import type { previewManualRecovery } from "@/lib/live-manual-recovery";
type Preview = Awaited<ReturnType<typeof previewManualRecovery>>;
export default function ManualLiveRecovery() {
  const [data, setData] = useState<Preview | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [operator, setOperator] = useState(""),
    [reason, setReason] = useState(""),
    [confirmation, setConfirmation] = useState("");
  const key = useRef<string | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/internal/live-manual-recovery", {
        cache: "no-store",
      });
      const body = await response.json();
      if (!response.ok) throw Error(body.error);
      setData(body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Preview unavailable.");
    }
  }, []);
  useEffect(() => {
    Promise.resolve().then(() => void load());
  }, [load]);
  const finalize = async () => {
    if (!data || data.session.manualRecovery) return;
    if (
      !window.confirm(
        `Finalize exactly ${data.totals.provisional} provisional entries in ${RECOVERY_NAME} as manual confirmed? No second inventory deduction. Make subsequent corrections from normal LIVE History.`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      key.current ??= crypto.randomUUID();
      const response = await fetch("/api/internal/live-manual-recovery", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "finalize",
          previewHash: data.previewHash,
          confirmationName: confirmation,
          operator,
          reason,
          idempotencyKey: key.current,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw Error(body.error);
      await load();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Conversion failed; refresh and retry safely.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="mx-auto max-w-4xl space-y-4 p-6 text-ld-white">
      <Link href="/golive/history" className="text-ld-cyan">
        ← LIVE History
      </Link>
      <h1 className="text-2xl font-bold">One-time manual LIVE conversion</h1>
      <p className="font-semibold">{RECOVERY_NAME}</p>
      <p>
        This page only converts this ended LIVE. After conversion, use the
        regular order editor in LIVE History for all price/product corrections
        and cancellations. Future provisional/TikTok sessions stay unchanged.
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
        className="rounded border border-ld-border p-3"
      >
        Refresh read-only preview
      </button>
      {data ? (
        <>
          <section
            role="status"
            className="space-y-1 rounded border border-ld-border p-4"
          >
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
              units: {data.totals.committedUnits} · Unknown-cost orders:{" "}
              {data.totals.missingCost}
            </p>
            <p>
              Known frozen cost: ${data.totals.costOfGoods.toFixed(2)} · Gross
              profit on known-cost orders:{" "}
              {data.totals.knownGrossProfit == null
                ? "unknown"
                : `$${data.totals.knownGrossProfit.toFixed(2)}`}
            </p>
            {data.session.manualRecovery ? (
              <p className="text-ld-green">
                Manual conversion completed. TikTok reconciliation is disabled
                for this session.
              </p>
            ) : (
              <p>
                Read-only preview — no changes applied. Exactly 217 provisional
                entries must pass all checks. Conversion preserves prices,
                auction numbers, frozen costs and FIFO allocations, with no
                second stock deduction.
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
          {data.session.manualRecovery ? (
            <Link
              href={`/golive/sessions/${data.session.id}#orders`}
              className="block rounded bg-ld-purple px-4 py-3 font-bold"
            >
              Open this LIVE in normal LIVE History →
            </Link>
          ) : (
            <section className="space-y-3 rounded border border-ld-amber p-4">
              <label className="block">
                Operator
                <input
                  aria-label="Operator"
                  className="mt-1 block w-full rounded border border-ld-border bg-ld-bg-elevated p-2"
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
              <label className="block">
                Type the exact session name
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
                  data.totals.provisional !== 217 ||
                  data.totals.entries !== 217 ||
                  confirmation !== RECOVERY_NAME ||
                  !operator.trim() ||
                  !reason.trim()
                }
                onClick={() => void finalize()}
                className="rounded bg-ld-purple px-4 py-3 font-bold"
              >
                Finalize session as manual confirmed
              </button>
            </section>
          )}
        </>
      ) : (
        <p>Loading read-only preview…</p>
      )}
    </main>
  );
}
