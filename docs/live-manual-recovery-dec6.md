# One-session manual recovery: 12/06(#129 SUN NIGHT)

This is an exceptional admin action for the **completed December 6, 2026 LIVE**, not a change to default LIVE behavior. No production session was read through an authenticated connection or mutated during development. The production read-only preview must verify the actual records before Apply is available.

## What conversion changes

The server resolves exactly one real session named `12/06(#129 SUN NIGHT)`, checks its New York start date is December 6, 2026, verifies it is ended and inactive, and requires exactly **217 currently provisional TikTok sales with active reservations**. Duplicate names, a changed count, missing records/indexes/products/lots, mixed paid/cancelled/refunded states or inconsistent FIFO data block conversion for review.

On explicit confirmation, a single guarded Redis script:

- Sets those 217 SaleRecords to `status: completed`, increments their sale versions and marks their commitments `source: manual`, `state: finalized`.
- Adds each sale's existing price/quantity to its product's confirmed accounting aggregate once.
- Removes only those sale IDs from the active reservation index.
- Sets this ended session's workflow to manual and records a permanent `dec6-129-manual-v1` recovery marker, including the exact converted sale ID allowlist, operator, reason and timestamp.
- Appends session and per-sale conversion audits with complete original sale/cost/FIFO snapshots. Original auction numbers, SKU-number mappings, prices, quantities, cost snapshots, allocations, presentation IDs and sequence counters stay intact.

It **does not write Product.inventory, product inventory versions, lots, receipt/stock transactions, costs, legacy retailPrice, TikTok orders/matches/bindings or any other session**. Existing room links and source-order evidence are retained as history. They are disabled for settlement, not deleted.

All 217 provisional entries—including known mistakes—are initially confirmed. The operator then corrects or cancels the erroneous entries. The tool does not guess which entry was accidental.

## How the reservation becomes consumption

At Record Sale, the current engine already lowered **available** inventory and wrote negative FIFO reservation transactions. Finalization changes that existing commitment's state; it never deducts those units again. The negative lot transactions remain the same historical consumption basis. Removing the active reservation makes derived on-hand stop including those sold units.

An oversold sale may have fewer committed units than its sale quantity. Preserve that distinction. A later cancellation restores only the actually committed units, never the oversold difference. Missing frozen costs remain unknown and remain excluded from cost-based profit calculations; they are not invented as zero-cost sales.

Conversion is one atomic CAS over the session, original sale records, aggregates, catalog and ledger/lot snapshots. A stale preview or an in-flight reconciliation cannot partially convert a subset: either its guarded data still matches or the whole conversion is rejected. Audit/index Redis types, the version counter and history timestamps are checked before any mutation. Repeating a successful conversion returns already converted and does not add accounting or move stock again. This is deliberately not a partially applied multi-batch migration.

## Corrections afterward

After conversion, open the session in **normal LIVE History**, select an order, and use the regular historical sale editor. The internal recovery page is conversion-only and links to that history page. Other ended-session and low-level legacy reservation-backed edit/cancel/restore guards remain unchanged. Normal edit/cancel endpoints dispatch only marked recovered records to the safe correction engine. Corrections require this exact recovered session, a sale on its captured allowlist, the current sale version, operator name, reason and durable idempotency key.

- **Wrong price:** replace the winning total, adjust confirmed revenue/profit, and retain original price plus before/after audit. No inventory, FIFO allocation or frozen cost changes.
- **Wrong product:** atomically restore the original product's actual committed quantity and its held FIFO allocations; require enough available replacement stock; consume the replacement product through FIFO and freeze that replacement cost. Update the sale/presentation/product indexes and both products' aggregates in the same mutation. Keep the original auction number, sale ID, winning total (unless explicitly corrected), quantity and all old cost/product evidence in audit.
- **Accidental extra sale:** select its original auction/record and use **Cancel / accidental extra sale** with a reason. Exclude its revenue and profit, restore its actual committed stock/lot quantities once, and keep the canceled SaleRecord and auction number in history. Do not delete it or renumber later entries.
- **Cancelled sale:** the same audited cancellation works when the item was not actually sold/shipped, or is physically in hand and sellable. The operator must explicitly confirm restoration of the original stock is correct. This cancellation action does not silently restock a shipped/refunded item.

The normal order editor supports price/product edits and whole-entry cancellation; it does not change quantity or auction numbers. Canceled records remain read-only; no generic restore/unlock bypass is introduced. Unknown replacement costs remain marked unknown. Insufficient stock, FIFO/ledger drift, changed records, invalid accounting, malformed audit/index storage or a reused key for different parameters reject the entire correction without an original-stock restoration first.

Each correction preserves complete before/after sale snapshots and its reason, and uses sale/session/catalog/ledger/aggregate/product-version/lot/PO snapshot guards. Two requests against the same sale version cannot both move stock. Retries after a lost response use the same request marker and are safe; a cancellation cannot restore twice, even with a different request key.

## TikTok exclusion and future LIVE behavior

`reconcileSession` returns disabled for this marker before adopting a room or reading source orders. Import/refresh orchestration does not advance its reconciliation cursor. Direct settlement rejects converted records even for generic manual paid/cancel/refund actions. Room binding rejects this recovered session; a settlement/binding already in flight loses its sale/session CAS if conversion wins first. If settlement wins first, conversion rejects its changed preview/state.

New sessions still default to provisional TikTok tracking through the existing start endpoint. Other manual, legacy and provisional sessions keep their existing guards and behavior. No global feature switch, session unlock or receipt change is introduced.

## Review and production Apply

After review/merge and a separately authorized normal deployment, sign in at:

`https://amoruh.com/internal/live-manual-recovery`

1. **Refresh read-only preview.** Verify the exact session ID/name/date, 217 provisional entries, committed units, recorded revenue and unknown-cost count. Opening this page never writes. Any reported issue blocks Apply; do not bypass it.
2. Enter operator/reason, type `12/06(#129 SUN NIGHT)` exactly, then explicitly confirm **Finalize session as manual confirmed**. The server recomputes and verifies the preview hash before committing.
3. Verify 0 provisional / 217 confirmed before corrections, and unchanged available inventory and original totals/costs. The session stays ended; TikTok reconciliation is disabled.
4. Open this LIVE from normal LIVE History and select an order. Find the mistaken records by auction/product/SKU. Correct the price/product or cancel the accidental extra entry after verifying stock. For one extra one-unit committed entry, cancellation reduces active confirmed entries to 216 and returns one unit. An oversold entry returns zero fictitious units.

No automatic rollback or reconnection to TikTok is provided. Do not delete recovery markers or rewrite committed records to undo conversion. Use the audited correction path. Full original conversion evidence remains available in `amoruh:live:manual_recovery_audit:<sessionId>` and each sale's existing audit stream.

## Validation

`test-live-manual-recovery.ts` runs actual Lua with fake Redis and 217 synthetic entries: split FIFO, unknown costs, oversell, no-lot legacy stock, intentionally repeated auction numbers and an unrelated session. It checks read-only preview; name/date/count/index/FIFO guards; stale preview and a racing settlement; preflight malformed audit/index/version rejection; zero conversion stock/lot/price/number/cost writes; exactly-once aggregates; idempotent conversion/corrections; price-only and product roundtrip corrections; once-only extra/oversold/no-lot cancellation; concurrent corrections; stock insufficiency; unchanged unrelated/TikTok data; future provisional sessions and auth/CSRF.

`test-live-manual-recovery-ui.tsx` checks read-only page load, exact-name/operator/reason/confirmation gates, converted-state display and the normal History link. `test-history-manual-recovery-ui.tsx` checks the regular order editor, price/product/cancel controls, stock confirmation, version/reason fields, retry-key preservation, retained cancelled records and unrelated-session locks. Normal HTTP endpoint tests also cover authentication, same-origin checks, stale versions and quantity-change rejection. Existing provisional LIVE, LIVE ledger (123 assertions), TikTok core (295 assertions), TypeScript, targeted ESLint and production build also pass. Tests do not use production credentials or data.
