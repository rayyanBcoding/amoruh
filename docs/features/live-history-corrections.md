# LIVE History price and product corrections

Open `/golive/history`, select the LIVE, then select its sale in the order ledger. Edit the selling price and/or search for the correct fragrance in the existing order detail window. Enter an operator/reason and save. Product changes additionally require confirmation that the original committed stock can safely be restored. History summary and order profit refresh after saving.

This applies to active and ended real LIVE sessions, including older manual sales, reserved provisional sales, and finalized/paid sales. It is not date/name-specific. The December 6 recovery retains its existing dedicated safeguards and normal History integration. Cancelled, refunded, returned, or inconsistent records remain protected; correcting a product is not a payment refund or physical return.

## Mutation contract

`POST /api/live/history-edit` requires authenticated same-origin requests, session/sale IDs, expected sale version, a permanent idempotency key, operator and reason. Only `newPrice`, `newProductId`, and the explicit stock confirmation are accepted as correction fields. Quantity, auction number, payment status, receipts and TikTok bindings cannot be changed through this endpoint.

- Price changes retain the frozen FIFO cost and move no stock. Provisional or confirmed revenue/profit is derived from the corrected sale. Confirmed product accounting aggregates change atomically.
- Product changes reverse the original held FIFO allocations, restore only the actually committed quantity (never invented oversold units), then consume the full replacement quantity using current FIFO availability/cost. Available stock and lot coverage are both checked. A legacy product with no lots uses its known cost; unknown cost stays unknown.
- Product/SKU presentation and product sales indexes follow the corrected identity. The sale ID, session, auction number, timing, original price, payment state and TikTok evidence remain intact. Product changes to TikTok-linked sales carry a review note; an existing conflicting TikTok product selection still blocks automatic matching.
- Full before/after audit entries and durable request markers survive retries. The shared atomic transaction checks sale/session/catalog/ledger/lot/accounting snapshots before any write. Stock or payment races return a conflict requiring reload.
- Provisional cancellation accepts fully reversed former-product ledger entries, but rejects any unexpected net commitment. After a product correction, cancellation releases only the replacement's commitment once. Paid-sale cancellation still requires refund/return review; this change does not unlock the legacy cancel/restore endpoints for ended sessions.

No migration or production backfill is needed. Installing this code does not modify existing sales. Missing/inconsistent original lots, commitments or accounting data block the affected correction for review instead of fabricating a stock/cost history.

## Verification

Hermetic tests execute the actual Redis Lua transaction and cover active/ended manual/provisional/paid/legacy corrections, profit, frozen costs, FIFO product swaps, index/presentation identity, oversold and unknown-cost cases, cancellation after a swap, replay/concurrency, settlement races, malformed storage, authentication and request validation. The UI test exercises the normal ended-session order detail window, price/product saves, confirmation and refresh, while preserving quantity/restore restrictions.
