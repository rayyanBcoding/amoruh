# Ask AMORUH in Go Live

A compact, separate panel beside existing product search. The main Go Live card, scanner, sale modal, auction numbering, FIFO, provisional workflow and TikTok integration are unchanged. This feature adds no server endpoint, schema field or write path.

## Audit and decisions

- `Product` already has `liveNotes.keyNotes/vibe/bestFor`, `sellingKeyNotes`, `sellingScentProfile`, `fragranceNotes`, `topNotes/middleNotes/baseNotes`, brand/name/concentration/size/condition/SKU/barcode, `gender`, `projection` and stock. Finder uses these existing fields; no duplicate scent metadata is stored. Internal operator notes/descriptions are not treated as researched scent evidence.
- `provisional-live.ts::inventoryAvailability` establishes **Product.inventory = available**, with physical on-hand = available + reserved. Finder reads inventory directly, never subtracts reservations twice or recommends physical on-hand as sellable. Draft/archived products are excluded; default results also exclude sold-out/nonpositive stock. Disabling In stock only reveals unavailable matches with disabled action buttons.
- `LiveSessionContext.selectProduct` and `addToQueue` are reused verbatim, preserving real/test routing. Load Now invokes the existing staging endpoint only. The stock re-read before either action is read-only; recording/No Sale remain separate actions. Search, typing, chips and result ranking cannot create a sale or advance the auction number.
- Existing Anthropic integration is for server-side intake parsing. No provider is needed here: `parseFinderIntent` and `findFragrances` are small pure entry points that could accept separately validated intent later. No AI call, external fragrance lookup, TikTok call, API key or browser provider SDK is introduced.
- `lootPrice` is documented as a LIVE deal price, but `db.ts` defaults absent input to zero and actual Go Live selling uses operator winning bids. It is not reliable as a current fixed auction quote. Costs/floors/MSRP/retail references are also unsuitable substitutes. Budget expressions are recognized but **not filtered**: the UI explicitly says no price ceiling was applied. A budget-only request returns no recommendations rather than a fabricated deal.

## Behavior and ranking

Type a note or natural phrase and press Enter/Search. Chips run the same search. Queries are capped at 300 characters. Results are bounded to 10 (helper maximum 12), with two-line names/full hover titles, identity, actual available stock, match reasons, and the existing Load Now/+ Queue actions. Draft-note warnings remain visible.

The deterministic parser recognizes common notes, scent profiles, men/women/unisex, spring/summer/fall/winter, dates/office/casual/party/formal and strong projection. Matching is conservative, based only on text actually present in catalog fields: e.g. oud/agarwood, sweet/vanilla/tonka/caramel and woody/cedar/sandalwood/vetiver. Audience requests admit the specified market category plus unisex, and do not guess unlabeled products' audience. This is merchandising metadata, not a restriction on who can wear a fragrance.

Scoring rewards exact note hits (100), note aliases (85), profile text (45–55), season/occasion (30–35), identity words (20), then partial text (5–8). Each additional matched condition receives a bonus. Gender is a filter; remaining preferences rank partial matches below products satisfying more requests. Reasons describe actual matched conditions; they do not claim that every requested preference matched. Negative scent requests such as "not too sweet" remove positive intent for the excluded term and exclude recorded matching cues. Products with no scent evidence are not recommended solely for an exclusion; absence of a cue is not proof about the actual fragrance.

"Like BR540", "similar to Sauvage", etc. resolve a reference from the local catalog, including sold-out references. BR540 is only a name alias for Baccarat Rouge 540; it does not supply any notes. Matching reference variants must have equivalent concentration/note/profile evidence; otherwise the user is asked for a more specific name/concentration. EDP/EDT qualifiers are supported. Alternatives are ranked by shared recorded note/profile words, with shared reasons. Missing/ambiguous references return an explicit message and no invented composition or external fallback.

## Freshness and failure handling

Go Live passes the root `LiveStateContext` catalog already delivered by existing SSE. Finder re-ranks locally when that catalog changes; it adds no steady catalog poll once this shared feed exists. Initial load, context action/version changes, focus/visibility changes and explicit Refresh use no-store catalog reads. If a shared feed is not yet available, a bounded 20-second catalog backstop is used. Overlapping background reads are avoided and late responses cannot replace a newer generation.

Before Load Now/Queue, re-read the current catalog and reject unavailable/draft/archived products. A failed catalog read clears stale recommendations; errors are visible and retryable. Network snapshot races are still possible between a stock read and staging, as with the existing scanner; staging does not consume stock. Existing final Record Sale checks remain authoritative and unchanged. No external or TikTok network work runs in the search/ranking path.

## Validation

- `scripts/test-fragrance-finder.ts`: vanilla, coffee+vanilla ranking, fresh men, sweet women, oud/agarwood, date night/office/seasons, strong projection, negative intent, partial text, all existing note fields, unknown gender, local similarity/missing/ambiguous references, price caveat, bounded 1,000-product local ranking and pure read-only behavior. Actual fake-Redis/Lua reservation engine verifies fully reserved physical stock is excluded and cancellation makes it available again. Actual existing Load Now endpoint stages at #27 with no sale/advance/inventory movement.
- `scripts/test-ask-amoruh-ui.tsx`: Enter/form, chips, stock toggle, full two-line identity/title, match/draft text, no incidental posts, existing select/queue real/test routing, late stock changes before action, stock/read/action failures, retry and shared SSE updates without another fetch.
- Existing Go Live search/cleanup UI, provisional LIVE, LIVE ledger (123 assertions) and TikTok core (295 assertions) regressions; TypeScript, targeted ESLint and production build.

No production data apply or automatic deployment is part of this change.
