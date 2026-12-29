"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { UnlinkRoomRecovery } from "@/components/golive/UnlinkRoomRecovery";
import type { LiveSession } from "@/lib/live-types";
import type { reconciliationRows } from "@/lib/tiktok/reconciliation";
type Detail = Awaited<ReturnType<typeof reconciliationRows>>;
export default function Reconciliation() {
  const [sessions, setSessions] = useState<LiveSession[]>([]),
    [rooms, setRooms] = useState<{ roomId: string }[]>([]),
    [sessionId, setSessionId] = useState(""),
    [roomId, setRoomId] = useState(""),
    [detail, setDetail] = useState<Detail | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const load = useCallback(async (id: string) => {
    try {
      const r = await fetch(
        "/api/internal/live-reconciliation" +
          (id ? "?sessionId=" + encodeURIComponent(id) : ""),
        { cache: "no-store" },
      );
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      if (id) setDetail(d);
      else {
        setSessions(d.sessions);
        setRooms(d.rooms);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Load failed");
    }
  }, []);
  useEffect(() => {
    Promise.resolve().then(() => void load(sessionId));
  }, [sessionId, load]);
  const run = async (action: string, saleId?: string) => {
    const reason = saleId
      ? window.prompt("Reason for this manual correction (required):")
      : undefined;
    if (saleId && !reason) return;
    const restockable =
      action === "restock"
        ? window.confirm(
            "Confirm this returned item was physically inspected and is sellable. Restore its original committed quantity once?",
          )
        : false;
    if (action === "restock" && !restockable) return;
    setBusy(true);
    setError("");
    try {
      let offset = 0;
      do {
        const r = await fetch("/api/internal/live-reconciliation", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            sessionId,
            roomId,
            action,
            saleId,
            reason,
            restockable,
            offset,
          }),
        });
        const d = await r.json();
        if (!r.ok) throw Error(d.error);
        offset = action === "reconcile" ? d.nextOffset : 0;
      } while (offset);
      await load(sessionId);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Action failed; safe to retry.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="mx-auto max-w-7xl space-y-4 p-6 text-ld-white">
      <Link href="/golive" className="text-ld-cyan">
        ← Go Live
      </Link>
      <h1 className="text-2xl font-bold">LIVE payment reconciliation</h1>
      <p>
        Refresh/import TikTok orders in Go Live, then reconcile stored orders
        here. Room + seller_sku must match exactly. No scan waits for TikTok.
        Historical sessions stay unchanged.
      </p>
      {error && (
        <p role="alert" className="text-ld-red">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <select
          aria-label="LIVE session"
          disabled={busy}
          value={sessionId}
          onChange={(e) => {
            setSessionId(e.target.value);
            setDetail(null);
          }}
          className="rounded bg-ld-bg-elevated p-2"
        >
          <option value="">Select session</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.status})
            </option>
          ))}
        </select>
        <select
          aria-label="TikTok room"
          disabled={busy}
          value={roomId}
          onChange={(e) => setRoomId(e.target.value)}
          className="rounded bg-ld-bg-elevated p-2"
        >
          <option value="">Select imported room</option>
          {rooms.map((r) => (
            <option key={r.roomId}>{r.roomId}</option>
          ))}
        </select>
        <button
          disabled={busy || !sessionId || !roomId}
          onClick={() => void run("bind")}
        >
          Link room to session
        </button>
        <button
          disabled={busy || !sessionId}
          onClick={() => void run("reconcile")}
          className="rounded bg-ld-purple px-4 py-2"
        >
          {busy ? "Working…" : "Reconcile all stored orders"}
        </button>
      </div>
      {sessionId && /#(?:138|139)(?!\d)/.test(sessions.find(s => s.id === sessionId)?.name ?? "") && (
        <UnlinkRoomRecovery key={sessionId} sessionId={sessionId} onChanged={() => void load(sessionId)} />
      )}
      {detail && (
        <>
          <p>
            Linked room: {detail.roomId ?? "Not linked"} · {detail.rows.length}{" "}
            AMORUH orders
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  {[
                    "Auction / TikTok SKU",
                    "Product / amount",
                    "AMORUH state",
                    "TikTok state",
                    "Stock adjustment",
                    "Review / manual fallback",
                  ].map((x) => (
                    <th key={x} className="p-2">
                      {x}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {detail.rows.map((r) => (
                  <tr key={r.sale.id} className="border-t border-ld-border">
                    <td className="p-2">
                      #{r.auctionNumber} / {r.tiktokAuction}
                    </td>
                    <td className="p-2">
                      {r.sale.sku} · ${r.sale.price} · Qty {r.sale.quantity}
                    </td>
                    <td className="p-2">{r.sale.status}</td>
                    <td className="p-2">{r.sourceState}</td>
                    <td className="p-2">
                      {r.inventoryAdjustment}
                      <br />
                      {detail.inventory[r.sale.productId]?.available} available
                      / {detail.inventory[r.sale.productId]?.reserved} reserved
                    </td>
                    <td className="space-x-2 p-2">
                      {r.review && <p className="text-ld-amber">{r.review}</p>}
                      {(
                        [
                          "paid",
                          "cancelled",
                          "refunded",
                          "returned",
                          "restock",
                        ] as const
                      ).map((action) => (
                        <button
                          key={action}
                          disabled={
                            busy ||
                            (action === "restock" &&
                              r.sale.status !== "returned")
                          }
                          onClick={() => void run(action, r.sale.id)}
                          className="text-xs text-ld-cyan underline"
                        >
                          {action === "paid"
                            ? "Confirm paid manually"
                            : action === "cancelled"
                              ? "Cancel / unpaid"
                              : action === "restock"
                                ? "Confirm restockable"
                                : action}
                        </button>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </main>
  );
}
