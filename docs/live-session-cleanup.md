# Go Live search readability and empty-session cleanup

Search filtering, barcode/SKU lookup, the six-result limit, and Load Now/Queue requests are unchanged. Result identity has its own full-width row: name wraps to two lines with a complete hover title; brand, concentration, size and condition wrap underneath. Audience/stock/SKU and optional notes remain secondary. Buttons sit underneath with 44px minimum height. The existing sidebar grows from 380px to 440/480px at desktop breakpoints; tablet/phone results use the available width. No product card or session operation is redesigned.

Recent Live Sessions and Live History now offer **Delete empty** for ended real sessions (including accidentally created sessions named “test december live”, “test2”, or “TEST API”). The existing isolated Test Live deletion path remains unchanged. A name is never proof of safety. The confirmation includes the session name and start date/time, and the server checks stored activity after confirmation. Success removes the row immediately; errors retain it with the reason.

Hard deletion is allowed only when all checks pass:

- Ended, not the active session pointer.
- No SaleRecords of any status, including orphan records absent from presentation indexes.
- No committed sales/reservation index, presentations (including No Sale), or previously consumed order/auction numbers.
- No core reconciliation binding/cursor, stored TikTok forward/reverse room/session associations in any stored environment namespace, or sale/reconciliation audit referring to the session.
- No inventory ledger reference to the session.

Sales already link their stock movements and audit records to the session through SaleRecords; the presence of any such sale blocks deletion even after cancellation, refund, or reservation release. Scan/queue-only display state is safe to remove. Recorded No Sales are conservatively retained as auction history. This change does not archive or hide sessions with business activity: it blocks deletion explicitly instead.

Cleanup deletes only session metadata, staged/queued display state, the session index member, and empty per-session indexes/counters. It does not delete products, inventory transactions, lots, SaleRecords, sale audit, TikTok records, or financial aggregates. A boolean deleted-session marker remains so a delayed legacy Sale/No Sale cannot recreate activity. No session name/date or financial content is retained in that marker.

Atomic final checks compare session identity, global mutation version, active pointer, binding/cursor, index cardinalities, sequence counters and the inventory ledger snapshot. Binding commits also guard session existence, preventing an in-flight bind from attaching to a deleted session. Failed/incomplete storage reads or concurrent mutations fail closed; retry after refreshing. Cleanup scans stored associations only and never calls TikTok APIs. Auth and same-origin checks protect DELETE independently of the site-wide gate.

Validation:

- `scripts/test-live-session-cleanup.ts`: ended-empty success; every safety category; orphan/reverse links in a separate fake TikTok store; fail-closed store failure; concurrent index/version/ledger/binding writes; delayed legacy Sale/No Sale; auth/CSRF; preserved unrelated inventory/sales/orders.
- `scripts/test-golive-search-cleanup-ui.tsx`: actual React components/provider, all four search inputs, complete identity/title, unchanged Load Now/Queue requests, confirmation cancellation, blocked deletion and immediate successful row removal.
- Headless Chromium against the actual Next.js page with mocked HTTP: 375, 768, 1280 and 1536px widths; names have a two-line cap, identity gets the result width, buttons remain at least 44px high, and result rows fit the viewport. Existing navigation overflow at narrow widths is outside this change.
- Existing LIVE ledger, provisional reconciliation, and TikTok core regression suites; TypeScript, targeted ESLint and production build.

No production cleanup or deployment is performed by this PR. After deployment, use Delete empty individually and confirm the displayed session; protected sessions remain in history.
