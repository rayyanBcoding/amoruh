"use client";

import { useState } from "react";
import type { LiveSession } from "@/lib/live-types";
import { formatDate, formatTime } from "@/lib/format";

export function DeleteEmptySessionButton({
  session,
  onDeleted,
}: {
  session: LiveSession;
  onDeleted: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const remove = async () => {
    if (
      !window.confirm(
        `Permanently delete empty LIVE session “${session.name}” from ${formatDate(session.startedAt)} at ${formatTime(session.startedAt)}?\n\nThe server will block deletion if it has sales, reservations, TikTok links, reconciliation, or inventory activity.`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/live/session/${encodeURIComponent(session.id)}`,
        { method: "DELETE" },
      );
      const body = await response.json();
      if (!response.ok || body.ok !== true)
        throw Error(body.error ?? "Session was not deleted.");
      onDeleted(session.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete session.");
    } finally {
      setBusy(false);
    }
  };
  if (session.status !== "ended") return null;
  return (
    <div className="shrink-0">
      <button
        type="button"
        aria-label={`Delete empty session ${session.name}`}
        disabled={busy}
        onClick={() => void remove()}
        className="min-h-11 rounded-lg px-3 py-2 text-xs font-semibold text-ld-red hover:bg-ld-red/10 disabled:opacity-50"
      >
        {busy ? "Checking…" : "Delete empty"}
      </button>
      {error && (
        <p
          role="alert"
          className="max-w-sm whitespace-normal text-xs text-ld-red"
        >
          {error}
        </p>
      )}
    </div>
  );
}
