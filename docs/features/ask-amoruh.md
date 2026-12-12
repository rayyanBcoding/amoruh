# Ask AMORUH in Go Live

A compact, separate panel beside existing product search. The main Go Live card, scanner, sale modal, auction numbering, FIFO, provisional workflow and TikTok integration are unchanged. This feature adds no server endpoint, schema field or write path.

## Audit and decisions

- `Product` already has `liveNotes.keyNotes/vibe/bestFor`, `sellingKeyNotes`, `sellingScentProfile`, `fragranceNotes`, `topNotes/middleNotes/baseNotes`, brand/name/concentration/size/condition/SKU/barcode, `gender`, `projection` and stock. Finder uses these existing fields; no duplicate scent metadata is stored. Internal operator notes/descriptions are not treated as researched scent evidence.
- `provisional-live.ts::inventoryAvailability` establishes **Product.inventory = available**, with physical on-hand = available + reserved. Finder reads inventory directly, never subtracts reservations twice or recommends physical on-hand as sellable. Archived products are excluded; stocked draft records remain eligible, matching normal Go Live; default results exclude nonpositive available stock. A stale sold-out label cannot veto positive available inventory. Disabling In stock only reveals unavailable matches with disabled action buttons.
- `LiveSessionContext.selectProduct` and `addToQueue` are reused verbatim, preserving real/test routing. Load Now invokes the existing staging endpoint only. The stock re-read before either action is read-only; recording/No Sale remain separate actions. Search, typing, chips and result ranking cannot create a sale or advance the auction number.
- Existing Anthropic integration is for server-side intake parsing. No provider is needed here: `parseFinderIntent` and `findFragrances` are small pure entry points that could accept separately validated intent later. No AI call, external fragrance lookup, TikTok call, API key or browser provider SDK is introduced.
- `lootPrice` is documented as a LIVE deal price, but `db.ts` defaults absent input to zero and actual Go Live selling uses operator winning bids. It is not reliable as a current fixed auction quote. Costs/floors/MSRP/retail references are also unsuitable substitutes. Budget expressions are recognized but **not filtered**: the UI explicitly says no price ceiling was applied. A budget-only request returns no recommendations rather than a fabricated deal.

## Behavior and ranking

Type a note or natural phrase and press Enter/Search. Chips run the same search. Queries are capped at 300 characters. Results are bounded to 10 (helper maximum 12), with two-line names/full hover titles, identity, actual available stock, match reasons, and the existing Load Now/+ Queue actions. Draft-note warnings remain visible.

The deterministic parser recognizes common notes, scent profiles, men/women/unisex, spring/summer/fall/winter, dates/office/casual/party/formal and strong projection. Matching is conservative, based only on text actually present in catalog fields: e.g. oud/agarwood, sweet/vanilla/tonka/caramel and woody/cedar/sandalwood/vetiver. Audience requests admit the specified market category plus unisex, and do not guess unlabeled products' audience. This is merchandising metadata, not a restriction on who can wear a fragrance.

Scoring rewards literal note/vibe hits (100), other canonical LIVE text (80), note aliases (60), identity words (30), other full-text evidence (25), and partial text (8); broader aliases score 35. Each additional matched condition receives a bonus. Gender is a filter; remaining preferences rank partial matches below products satisfying more requests. Reasons describe actual matched conditions; they do not claim that every requested preference matched. Negative scent requests such as "not too sweet" remove positive intent for the excluded term and exclude recorded matching cues. Products with no scent evidence are not recommended solely for an exclusion; absence of a cue is not proof about the actual fragrance.

"Like BR540", "similar to Sauvage", etc. resolve a reference from the local catalog, including sold-out references. BR540 is only a name alias for Baccarat Rouge 540; it does not supply any notes. Matching reference variants must have equivalent concentration/note/profile evidence; otherwise the user is asked for a more specific name/concentration. EDP/EDT qualifiers are supported. Alternatives are ranked by shared recorded note/profile words, with shared reasons. Missing/ambiguous references return an explicit message and no invented composition or external fallback.

## Freshness and failure handling

Go Live passes the root `LiveStateContext` catalog already delivered by existing SSE. Finder re-ranks locally when that catalog changes; it adds no steady catalog poll once this shared feed exists. Initial load, context action/version changes, focus/visibility changes and explicit Refresh use no-store catalog reads. If a shared feed is not yet available, a bounded 20-second catalog backstop is used. Overlapping background reads are avoided and late responses cannot replace a newer generation.

Before Load Now/Queue, re-read the current catalog and reject unavailable or archived products. A failed catalog read clears stale recommendations; errors are visible and retryable. Network snapshot races are still possible between a stock read and staging, as with the existing scanner; staging does not consume stock. Existing final Record Sale checks remain authoritative and unchanged. No external or TikTok network work runs in the search/ranking path.

## Validation

- `scripts/test-fragrance-finder.ts`: vanilla, coffee+vanilla ranking, fresh men, sweet women, oud/agarwood, date night/office/seasons, strong projection, negative intent, partial text, all existing note fields, unknown gender, local similarity/missing/ambiguous references, price caveat, bounded 1,000-product local ranking and pure read-only behavior. Actual fake-Redis/Lua reservation engine verifies fully reserved physical stock is excluded and cancellation makes it available again. Actual existing Load Now endpoint stages at #27 with no sale/advance/inventory movement.
- `scripts/test-ask-amoruh-ui.tsx`: Enter/form, chips, stock toggle, full two-line identity/title, match/draft text, no incidental posts, existing select/queue real/test routing, late stock changes before action, stock/read/action failures, retry and shared SSE updates without another fetch.
- Existing Go Live search/cleanup UI, provisional LIVE, LIVE ledger (123 assertions) and TikTok core (295 assertions) regressions; TypeScript, targeted ESLint and production build.

No production data apply or automatic deployment is part of this change.


## Canonical matching correction (December 12)

Audit facts: the previous matcher already read saved `liveNotes.vibe`, and Chrome Legend with `Fresh, clean, easy` matched in isolation and in the last supplied 447-product export. A missing saved-vibe field alone does not establish the reported production incident's cause. Reproducible omissions were found: (1) the same score for literal Fresh and generic aromatic/clean aliases, followed by a silent top-ten cutoff; (2) a secondary `sold_out` label vetoing positive available inventory; (3) schema-specific term buckets preventing recognized terms from searching all fields. It also did not call the canonical `getLiveNotesView` renderer helper, and an older shared catalog snapshot could disagree with the refreshed current-product card. The exact current production variant/payload was not available during this code audit; the regression covers these identified failure paths rather than falsely claiming the old code never searched vibe.

`buildFinderText` now calls the same `getLiveNotesView` used by `LiveNotesCard`, and builds an ephemeral normalized document from its key notes, vibe and best-for plus all existing selling/legacy note fields and identity/audience/concentration text. Every requested word searches this document; ordinary multiword preferences remain OR matches, rewarded for more evidence. Market audience, explicit exclusions and stock remain filters. Known note names keep exact word/alias boundaries so Rose is not mislabeled from Rosemary; incomplete words still receive clearly labeled partial-text matches. Apostrophes/possessives, case, hyphens, commas and whitespace normalize consistently (including men's/men’s). No new notes or external AI API is introduced.

Literal note/vibe hits score above canonical LIVE text, identity and broader partial text; aliases no longer tie with exact Fresh. The displayed product wins equal-score ties only, so a currently loaded matching Chrome Legend remains visible without overriding more relevant multi-condition results. Results still show ten at a time but now show a total count and Previous/More controls; later matches are not silently discarded. The result's canonical note/vibe/best-for text is shown under its match reasons.

Positive `Product.inventory` (already available after reservations) is authoritative over the sold-out label in matching and Load Now/Queue validation; archived restrictions remain; draft records are eligible. New current-product session snapshots update the search document from the exact displayed product and explicit available count. A newer no-store catalog check is not repeatedly overwritten by an old current-card object. Searches refresh catalog data in the background, and saving notes on the current card immediately refreshes the session snapshot instead of waiting for polling. No separate persisted note index is maintained. No search/refresh/paging action creates a sale or moves inventory.

`test-finder-canonical-regression.tsx` renders the real Chrome Legend LIVE Notes card from the existing full-catalog fixture, then searches fresh/FRESH/fresh clean/apple/summer; checks crowded alias ranking, equal-score displayed-product preference, pagination, positive stock with stale sold-out/secondary counts, current-vs-catalog stock, all canonical/legacy fields, vanilla/oud/rose, multiword OR and natural requests. The existing UI test now exercises Chrome's visible Fresh vibe, stale-label Load Now, displayed-product ties, all 16 matches across pages and no paging writes. Existing pure Finder and real reservation-engine tests remain in place.


## Confirmed production cause: stocked draft records (December 12)

The newer user-supplied full export has 447 products: **439 draft, 6 sold_out and 2 active**. Of the positive-stock records, **222 are draft**. `intake-product-linking.ts` creates new products with `status: "draft"`; receiving does not make that listing status a stock lock, and the existing Go Live select/record path uses actual available inventory. The Finder wrongly treated draft as an exclusion. This—not missing Fresh text—explains the supplied production failure.

Exact Chrome Legend records in this export:

| Variant | ID | Available | Status | Default Fresh search after fix |
| --- | --- | ---: | --- | --- |
| 75 mL | p_1788591587928_dhiono | 1 | draft | Included, first page |
| 4.2 oz | p_1793929835988_jheka2 | 17 | draft | Included, first page |
| 3.4 oz | p_1794090031202_rqhso9 | 0 | draft | Excluded: no available stock |

All three already store `Fresh, clean, easy`. Against this exact full export, the deployed filter returned **1** Fresh match and no Chrome Legend; removing the draft check returns **103** matches, including both stocked Chrome variants on the first page without a loaded-product preference. No status, quantity, notes or price data needs editing.

The focused correction removes the draft veto from both deterministic matching and pre-action Load Now/Queue validation. Archived products remain excluded and zero available stock (including fully reserved products) stays blocked. No bulk activation, sale/inventory mutation or scanner/auction change is introduced.

`finder-chrome-production-dec12.json` preserves only public identity, status, stock and fragrance metadata for the three real records. `test-finder-production-drafts.tsx` reproduces the old failure (**0 vs 2**) before the fix, then verifies exact draft variants, actual rendered card notes, Fresh/apple/summer/natural requests, zero-stock/archived guards and catalog immutability. The canonical regression now uses these production statuses instead of forcing active, and the UI test exercises a stocked draft through existing Load Now and Queue. The earlier metadata-only fixture omitted status, which hid this error; that coverage gap is now explicit and corrected.
