"use client";
import { useState } from "react";
import type { previewRoomUnlink } from "@/lib/live-room-unlink";
type Preview = Awaited<ReturnType<typeof previewRoomUnlink>>;
export function UnlinkRoomRecovery({
  sessionId,
  onChanged,
}: {
  sessionId: string;
  onChanged: () => void;
}) {
  const [preview, setPreview] = useState<Preview | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [operator, setOperator] = useState(""),
    [reason, setReason] = useState(
      "Wrong TikTok room linked; unlink before verifying the correct room.",
    );
  const prepare = async () => {
    setBusy(true);
    setError("");
    setPreview(null);
    try {
      const r = await fetch(
        `/api/internal/live-room-unlink?sessionId=${encodeURIComponent(sessionId)}`,
        { cache: "no-store" },
      );
      const p = await r.json();
      if (!r.ok) throw Error(p.error);
      setPreview(p);
      setOperator(
        p.recovery?.phase === "blocked"
          ? p.recovery.operator
          : (p.session.operator ?? ""),
      );
      if (p.recovery?.phase === "blocked") setReason(p.recovery.reason);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Preview failed.");
    } finally {
      setBusy(false);
    }
  };
  const apply = async () => {
    if (!preview || !operator.trim() || !reason.trim() || busy) return;
    if (
      !window.confirm(
        `Unlink TikTok reconciliation for ${preview.session.name}\nStarted: ${preview.session.startedAt}\n${preview.entries} AMORUH entries (${preview.provisional} provisional, ${preview.settled} settled)\nRooms: ${preview.roomIds.join(", ") || "cleanup pending"}\nSales, inventory, prices and FIFO costs will not be reversed. No orders will be refreshed or reconciled. Continue?`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/internal/live-room-unlink", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId,
          previewHash:
            preview.recovery?.phase === "blocked"
              ? preview.recovery.previewHash
              : preview.previewHash,
          confirmationName: preview.session.name,
          operator,
          reason,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      setPreview(null);
      onChanged();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Unlink failed. Refresh preview to resume safely.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-label="Room unlink recovery"
      className="space-y-2 rounded border border-ld-border p-3"
    >
      <p className="text-sm">
        Scoped recovery for #138 (Dec 24) and #139 (Dec 26). Preview saved sale
        states before removing an incorrect TikTok room link.
      </p>
      <button
        disabled={busy}
        onClick={() => void prepare()}
        className="rounded border border-ld-border px-3 py-2"
      >
        Preview unlink / resume
      </button>
      {error && (
        <p role="alert" className="text-ld-red">
          {error}
        </p>
      )}
      {preview && (
        <div className="space-y-2">
          <p>
            {preview.session.name}: {preview.entries} entries ·{" "}
            {preview.provisional} provisional · {preview.settled} settled
          </p>
          <p>
            Room(s): {preview.roomIds.join(", ") || "Not linked"}
            {preview.recovery?.phase === "blocked"
              ? " · Cleanup pending; automatic reconciliation blocked"
              : ""}
          </p>
          {preview.issues.length > 0 && (
            <ul>
              {preview.issues.map((i) => (
                <li key={i} className="text-ld-red">
                  {i}
                </li>
              ))}
            </ul>
          )}
          <label className="block">
            Operator
            <input
              aria-label="Unlink operator"
              maxLength={100}
              readOnly={preview.recovery?.phase === "blocked"}
              value={operator}
              onChange={(e) => setOperator(e.target.value)}
              className="ml-2 rounded bg-ld-bg-elevated p-2"
            />
          </label>
          <label className="block">
            Reason
            <input
              aria-label="Unlink reason"
              maxLength={1000}
              readOnly={preview.recovery?.phase === "blocked"}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="ml-2 w-full rounded bg-ld-bg-elevated p-2"
            />
          </label>
          <button
            disabled={
              busy ||
              !operator.trim() ||
              !reason.trim() ||
              (!preview.recovery && preview.issues.length > 0) ||
              (preview.recovery?.phase !== "blocked" &&
                preview.issues.length > 0)
            }
            onClick={() => void apply()}
            className="rounded bg-ld-amber px-3 py-2 text-ld-bg"
          >
            {busy
              ? "Unlinking…"
              : preview.recovery?.phase === "blocked"
                ? "Resume unlink cleanup"
                : "Unlink this session’s TikTok room"}
          </button>
        </div>
      )}
    </section>
  );
}
