# Provisional LIVE sales and TikTok reconciliation

## Audit of the previous implementation

- Scan/select only staged the current product. Recording created a completed SaleRecord, a sold presentation, and immediate available inventory/FIFO lot depletion. No Sale created a presentation without a sale or stock write. Both left the current card loaded.
- `liveOrderNumber` was assigned atomically to sales only. No Sale did not consume it. There was no staged auction number.
- Sales already froze landed costs, maintained product aggregates and audit records, and protected legacy corrections with versions/idempotency and ended-session guards.
- TikTok imports stored projected orders separately, keyed auction slots by room + seller_sku, and exposed paid/conflict states and operator product matches. They did not settle AMORUH SaleRecords.

## Focused architecture

New real sessions default to `saleWorkflow: provisional`. An operator can choose **Manual confirmed sales** before starting instead. Sessions without this field retain the legacy engine and numbering. Test Live retains its existing isolated engine.

One atomic auction sequence covers Record Sale AND No Sale. Scan/select do not touch it. The staged card shows its next auction number. Resolution checks the expected number, staged product, active session, product, ledger and product version before committing. A reservation creates the existing SaleRecord once, with status `provisional`, frozen cost and a commitment containing the original FIFO allocations. Concurrent resolutions cannot assign the same number. Browser session storage preserves the original request key/auction across a lost response and reload; successful responses clear it. This is retry recovery, not an offline order queue.

`Product.inventory` and lot remaining continue to represent **available** units, so existing selling paths cannot sell a reserved unit. The reservation ledger on the SaleRecord supplies reserved units; physical on-hand = available + reserved. No schema rewrite or new database service is required. The current card shows all three. Dashboard cost valuation includes known frozen costs of reserved physical units; its unit summary explicitly labels available units. Frozen costs remain attached to refunded/returned SaleRecords. Existing confirmed-sales reporting excludes non-completed sales, as before; this does not introduce a new net-refund P&L model.

Reservation, sale/presentation, sequence, product version, lot transactions, indexes and audit write atomically in Redis after snapshot comparisons. Durable operation markers do not expire. `sale_reservation` and `reservation_release` identify stock movements. Paid finalization changes status/confirmed aggregates without another stock write. Cancellation releases only the actual committed quantity and original allocations once. An explicitly allowed oversell has no fictitious stock to restore.

## Reconciliation and exceptions

Open `/internal/live-reconciliation` (also linked from Go Live). Import/refresh TikTok orders using the existing controls, select the AMORUH session, explicitly link its imported room, and reconcile stored orders. A prior explicit single-room session link can be adopted. Neither latest-room guessing nor SKU offsets are used. Room binding cannot be reassigned or shared with another session. Bind before the first auction when possible; never restart AMORUH numbering halfway through the same TikTok room.

The exact room + decimal auction number (`seller_sku`) must resolve to one auction order/line. Conflicting paid orders, conflicting existing product matches, missing/mismatched quantity, or different currency/price require review. A missing quantity is inferred only for a single-unit AMORUH sale. TikTok `sale_price` is compared as unit price × quantity against the recorded winning total; mismatches are not silently repriced.

- **PAID:** confirm the existing sale; remove its active reservation index entry; no second depletion.
- **Terminal unpaid/cancelled:** cancel and release reserved units exactly once.
- **Unpaid but still open:** keep pending. A still-payable order is not a failed payment. Use audited **Cancel / unpaid** only when the payment window is over if TikTok has not supplied a terminal state.
- **Cancelled after paid:** remove confirmed accounting, preserve consumed stock, flag physical-stock review.
- **REFUNDED:** record refund status/remove confirmed accounting; no stock return.
- **RETURNED:** record returned status; no stock return. The explicit **Confirm restockable** action requires a reason and physical inspection confirmation and restores original committed stock once.
- **Late paid after cancelled/refunded/returned:** review; never silently reserve or deduct again.

Manual actions require a reason. Manual-session sales confirm immediately and are excluded from automatic settlement. Managed sales cannot use legacy edit/cancel/restore endpoints; use reconciliation actions, which preserve their commitment ledger. There is no automatic identity/price/quantity rewrite of a managed receipt.

Reconciliation works after a LIVE ends without unlocking historical sale editing. It never creates another SaleRecord. Source order version/update timestamps, core sale CAS, and order-claim guards make retries safe. Older imported source updates cannot replace newer projections. Explicit imported refund/return status is recognized; pending/partial/unknown return states require review. No separate TikTok returns integration is added here.

Successful manual imports/refreshes reconcile up to 25 managed sales per linked session, persisting a continuation cursor. **Reconcile all stored orders** drains all batches. There is no scheduled polling/webhook added. Scan/select/render do not call TikTok APIs; only refresh/import does.

## Rollout, migration and operational limits

1. Merge/review, then deploy separately through the normal process. This PR does not deploy or apply production data.
2. End any existing legacy session normally. Start a **new** provisional session at the start of a new TikTok auction sequence. Its first slot is #1.
3. Import and bind the correct room; refresh orders/reconcile, review exceptions, and verify a known paid/cancelled order before broader use.
4. Existing sessions/sales/receipts and sequence keys are not backfilled, renumbered or converted. Do not infer mappings for historical No Sales; their prior sales-only numbering cannot be safely migrated automatically.
5. Do not remove the new reservation engine while pending commitments exist. First reconcile/cancel pending sales and retain commitment/audit data; rolling back UI alone does not release reservations.

The source order store can use a separate Redis database. Source re-read and monotonically checked versions provide eventual reconciliation, not a distributed transaction with TikTok. Reconcile again if an order changes during a pass. Conflicts fail safely for retry/review.

The new engine guards the current whole-catalog/ledger snapshots and bumps existing product versions. Existing unrelated legacy inventory writers are not rewritten into a new universal transaction engine in this change. As with the prior architecture, avoid simultaneous bulk stock rewrites/replacements during LIVE receiving/selling; review the existing whole-document writer concurrency model before adding such jobs.

No inventory intake receipt, cost, catalog enrichment, SaleRecord backfill, Product.retailPrice, or historical product identity mutation is performed by deployment.

## Validation

- `npx tsx scripts/test-provisional-live.ts`: actual Lua execution using fake Redis; real scan route staging; auction/no-sale sequence, concurrent submit/idempotency, reservation and frozen FIFO cost, valuation and provisional/confirmed totals, source price/quantity/unpaid guards, paid/cancel/refund/return, once-only restock, stale import, ended-session settlement, room isolation, oversell and manual fallback; reconciliation authentication rejects missing credentials.
- `npx tsx scripts/test-provisional-live-ui.tsx`: actual context provider; committed request with lost response, updated poll, reload and retry reuse the original key/auction.
- Existing LIVE ledger (123 assertions), TikTok core (295 assertions), dashboard bulk-read regression, TypeScript, touched-file ESLint and production build.

Tests use local fake stores. No live TikTok credentials or production data were available for an end-to-end production import.
