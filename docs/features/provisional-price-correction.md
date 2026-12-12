# Correct a provisional LIVE selling price

A mistyped bid (for example an accidentally pasted long number on auction #170) can be corrected to $27 without ending an active LIVE, and also from normal LIVE History after that LIVE ends. The order must still be provisional, TikTok-sourced and reserved/unreconciled. Confirmed, cancelled, refunded, returned, manually recovered and legacy orders keep their existing correction rules.

## Operator path

- **Active LIVE:** Go Live → Orders → search `170` → open the order.
- **Ended LIVE:** LIVE History → open the correct session → Orders → search `170` → open the order.
- In **Correct provisional selling price**, enter **27**. For multi-unit entries this is the **total price for all units**, matching the existing SaleRecord contract.
- Operator and a typo-correction reason are prefilled from the session/default and remain editable. Click **Update price**.
- The detail/ledger/session statistics refresh. Ended LIVE History now shows separate provisional revenue/cost/profit cards (rather than only confirmed totals), so pending orders remain visible after the LIVE ends. Revenue becomes the corrected sale amount; gross profit is recalculated using the original frozen FIFO cost. Unknown costs remain unknown and excluded from known-cost profit totals.

The app does not find or modify auction #170 globally: the action targets the exact SaleRecord/session selected by the operator. This patch contains no production data mutation or migration and does not automatically correct any real #170.

## Write scope and safeguards

Dedicated authenticated same-origin `POST /api/live/provisional-price` accepts only sessionId, saleId, newPrice, expectedVersion, operator, reason and idempotencyKey. No product/quantity/cancellation/payment/stock fields are accepted.

Only the existing sale's price, first originalPrice, correctedAt/correctedBy and saleVersion change. A full before/after audit with operator/reason is appended, the existing SSE invalidation counter is bumped, and a permanent fingerprinted retry marker is written. No inventory/catalog/product-version, FIFO/lot/allocation/receipt transaction, auction sequence, staging/queue/session, order binding, reservation index or confirmed aggregate is written. Profit is derived from sale price minus frozen total cost; it is never invented or persisted separately. Confirmed revenue stays separate until reconciliation.

Atomic Lua checks the entire sale and session snapshot. For an active session it also checks the real active-session pointer; an ended unreconciled session can be corrected even if a later LIVE has begun. Competing edits, reconciliation or a session ending during the correction lose the compare-and-swap and require refresh. All audit/counter storage checks happen before mutation. A reused request key with changed parameters is refused; retrying the same request adds no audit or inventory movement. A later correction retains the first original price. Subsequent TikTok PAID settlement uses the corrected record and still does not deduct stock again.

The server exposes a **separate price capability**; generic edit/cancel/restore endpoints are not unlocked. Ended-history UI explicitly opts into that one capability while remaining otherwise read-only. The modal displays the actual Provisional status rather than incorrectly describing every non-confirmed order as Cancelled.

## Validation

- `scripts/test-provisional-price-correction.ts`: actual reservation/FIFO engine and Lua API writes, long-number #170 → $27, $10 frozen cost → $17 profit, stock/reservations/lot/index/auction preservation, narrow key write allowlist, known/unknown costs, original price/audit, replay/conflicting key/stale version, competing operators, reconciliation/session-end/active-pointer races, malformed audit/counter rejection, authentication/CSRF, strict request fields, unchanged generic guards and ended correction while another LIVE is active.
- `scripts/test-provisional-price-ui.tsx`: price-only controls, profit preview, immediate running LIVE revenue/profit refresh via the existing context callback, invalid price/reason checks, lost-response retry key/version preservation, ended-history capability, settled lock and unknown costs.
- Existing provisional LIVE, ledger, recovery, recovery UI and TikTok regressions, TypeScript, targeted lint and production build.

The test Redis adapter now represents integers outside Fengari's 32-bit range as Lua numbers (matching real Redis Lua doubles), so a genuinely long pasted price can be tested without fixture overflow.
