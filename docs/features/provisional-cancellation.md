# Cancel an unpaid provisional LIVE sale

The normal order editor now has **Cancel sale** for reserved provisional TikTok-workflow sales in both active Go Live and ended LIVE History. It does not require the one-session manual-recovery page.

## Operator flow

Open the correct LIVE → Orders → select the sale → **Cancel sale**. The inline confirmation shows the product, original auction number, amount and actual committed quantity. Enter/verify operator and a reason (default: Failed payment), confirm the committed units were not shipped or are physically in hand and sellable, then choose **Confirm cancellation**. Back performs no mutation and resets the stock acknowledgement.

The record becomes cancelled, disappears from provisional revenue/cost/profit totals, and releases only its actual commitment once. Its original sale ID, price, quantity, cost/FIFO snapshot, auction number and audit history remain. The row and session totals refresh immediately. Retrying a lost response is safe. There is no generic Restore action for a cancelled reservation.

## Limits

This action is for failed-payment/unpaid cancelled reservations. Paid/finalized, refunded or returned records are refused server-side and do not gain automatic stock restoration. Confirmed payments need the existing reconciliation refund/return/restock review; the editor explains that restriction. Existing active legacy cancellation controls and the December 6 manual-recovery correction path remain unchanged. No global historical lock is removed.

## Backend

Dedicated authenticated, same-origin `POST /api/live/provisional-cancel` accepts only sessionId, saleId, expectedVersion, operator, reason, stockRestorationConfirmed and idempotencyKey. Product, quantity, price and arbitrary lifecycle fields are refused.

The separate cancellation capability requires a real active or ended provisional-workflow session, matching sale/session IDs, status provisional and commitment reserved with TikTok source. Recovered manual sessions are excluded. Active sessions must still own the real active-session pointer; ended sessions can be corrected while a newer LIVE exists.

The transaction validates committed quantity, allocation/lot identities, held FIFO movements, active reservation membership, safe inventory counters, operator/reason and a durable fingerprinted request key. Atomic Lua checks complete sale/session/catalog/ledger/product-version/lot snapshots, active pointer when relevant, reservation membership and audit/index/counter types **before writes**. Races with payment, receiving, another cancellation, price correction or session end reject without overwriting that other operation.

Cancellation updates only the original sale's cancelled fields/version and commitment state, available inventory plus the actual committed quantity, that product's inventory version, append-only FIFO reservation-release events, reservation index, audit and SSE counter/request marker. It does not change the frozen cost/allocations, lot received quantities, receipts/POs, original price, session/queue/presentation, auction sequence, TikTok bindings/orders or confirmed sales aggregates.

Only allocated lot units receive ledger releases; legitimate no-lot legacy stock inside the new commitment is restored from its canonical committed quantity. Oversold units that were never committed are not invented. A zero-commitment oversold sale changes status/accounting without adding inventory. Failed storage/FIFO validation blocks the complete cancellation for review.

Existing TikTok settlement already treats repeated cancellation as a no-op and routes paid-after-cancellation to manual review rather than recommitting stock; that behavior is preserved.

## Validation

- `test-provisional-cancellation.ts`: actual FIFO/reservation engine and Lua; active/ended sessions; split lots; exact-once release; removed provisional totals; retained audit/number/frozen cost; unrelated stock/receipts/bindings/sequence preservation; no-lot/oversold/zero-commitment cases; corrected prices; concurrent cancels; payment/price/receiving/end races; malformed audit/counter/index/FIFO refusal; paid/refunded/returned refusal; authentication/CSRF; unknown request fields; unchanged generic cancellation guard; no automatic paid re-commit.
- `test-provisional-cancellation-ui.tsx`: normal editor, identity/quantity confirmation, operator/reason/stock gate, Back, lost-response retry key/version, immediate totals refresh, retained cancelled record/no Restore, ended-history opt-in and paid guard.
- Existing provisional price/API/UI, provisional LIVE, LIVE ledger, manual recovery/API/UI and TikTok regressions; TypeScript, targeted ESLint and production build.

The test Redis adapter now supports Lua ZSCORE so the reservation membership guard runs in the real script rather than being mocked.

No production sale is cancelled and no deployment occurs during development. After merge/deployment, refresh Go Live or LIVE History; no Apply step is needed.
