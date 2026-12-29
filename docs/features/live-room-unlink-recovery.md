# Scoped room unlink recovery: #138 / #139

This recovery is limited by BOTH session number and America/New_York start date: #138 on December 24, 2026 and #139 on December 26, 2026. It never selects the latest two sessions dynamically.

Open `/internal/live-reconciliation`, choose the session, then **Preview unlink / resume**. The preview is read-only and reports canonical AMORUH entry/provisional/settled counts and every currently associated room. These are saved sale states, not the displayed TikTok status suggestions. Supply operator/reason and confirm the session/date/count/room before applying. Repeat separately for the other session. Then import and verify the correct TikTok room before explicitly linking it.

Production access was unavailable in the implementation workspace (the existing reconciliation endpoint returned HTTP 401). No production session state or counts were verified and no production unlink was applied while preparing this patch. Test fixture counts are not production observations.

## Guardrails

- Only ended, inactive, provisional-workflow sessions are eligible. Every canonical sale must be a reserved TikTok provisional sale, with consistent session/reservation indexes and no prior settlement evidence. If any sale is confirmed, cancelled, refunded, returned, or contains TikTok settlement evidence, stop for manual review. This action does not reverse mistaken confirmations or accounting.
- Prices, quantities, auction numbers, product identity, frozen FIFO/cost, inventory, reservations, receipts and imported TikTok orders/product matches are preserved. Only room-related metadata, affected sale versions, reconciliation cursor and an audit trail change.
- The AMORUH binding becomes an explicit null-room tombstone first, with full sale/session/claim snapshot CAS. Stale in-flight automatic settlement cannot apply against the old binding. An older secondary link cannot be automatically adopted while the tombstone exists.
- Primary room claims are released only when owned by this session. Secondary session-to-room links are emptied; room-to-session links are removed only when owned by this session. Foreign ownership is preserved.
- TikTok can use a separate Redis database. Cleanup there uses snapshot CAS and a durable completion marker. Failure leaves AMORUH safely blocked. Refresh preview and use **Resume unlink cleanup**, retaining the original request metadata. A changed secondary link stops for review instead of deleting somebody else's association.
- Binding a new room is blocked while cleanup is pending. After completion, normal explicit linking works; reservation-level old-room references have been cleared only for untouched provisional sales. New binding idempotency includes the unlink generation so an old successful bind marker cannot suppress the new binding write.
- No order refresh, reconciliation, sale settlement, stock restoration, or deployment is triggered by the unlink UI.

Authenticated same-origin API: `GET /api/internal/live-room-unlink?sessionId=...` previews; `POST` accepts only `sessionId`, `previewHash`, exact `confirmationName`, `operator`, and `reason`.

Tests use separate fake app/TikTok databases and execute the actual Lua. Coverage includes read-only preview, exact scope, untouched financial/stock/source records, room cleanup, durable retries, stale-link non-adoption, relinking, settled/evidence refusal, settlement races, secondary outage/resume, foreign ownership, authentication/CSRF, and UI confirmation gates.
