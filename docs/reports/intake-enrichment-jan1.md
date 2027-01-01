# January 1 intake enrichment

Prepared from the latest user-supplied full-catalog export: **518 products**, including sold-out listings. This patch prepares metadata only; it does not apply production data or deploy.

## Planned changes

- Add LIVE Notes and a usable retail reference for 30 previously unfilled products (28 in stock, two sold out).
- Repair two unusable estimated references whose exact product identities were renamed. These keep their existing notes and require explicit, reviewed current-identity recipes.
- Preserve all 447 historical recipes exactly; append 32 current-identity recipes. Recipe identity is now keyed by product ID **and** exact identity, allowing a reviewed historic/current label pair to coexist without fuzzy matching.
- Preserve all existing usable prices, saved notes/review flags, inventory, costs, product identity/gender/status, Product.retailPrice, receipts, SaleRecords, LIVE sessions and reservations.

## Full-catalog preview

| Metric | Before | Projected after apply |
| --- | ---: | ---: |
| Total products | 518 | 518 |
| Products with LIVE Notes | 486 | 516 |
| Missing/unresolved notes | 32 | 2 |
| Verified retail (current display) | 35 | 36 |
| Estimated retail (current display) | 451 | 482 |
| Manual retail | 0 | 0 |
| Missing usable retail | 32 | **0** |
| In stock | 165 | 165 |

Existing verified records are preserved byte-for-byte; aged observations may already display as estimates under the existing 30-day policy. The two remaining note issues are the pre-existing Carrera Jeans Original White Donna tester and Guess Seductive Desire 4PC Set. Their ambiguous identities are not guessed.

## Reviewed additions

| Product / SKU | Retail reference | Reference size | Notes |
| --- | ---: | --- | --- |
| Juicy Couture Couture Couture · 719346128070 | ~$100 | 100 mL | New card |
| Paco Rabanne Invictus (Tester) · 3349668515677 | ~$130 | 100 mL | New card |
| Coach Signature · 3386460086332 | ~$130 | 100 mL | New card |
| Mont Blanc Explorer Extreme · 3386460153805 | ~$145 | 100 mL | New card |
| Versace Pour Homme · 8011003995950 | ~$120 | 100 mL | New card |
| Jean Paul Gaultier Le Beau · 8435415017220 | ~$160 | 125 mL | New card |
| Jean Paul Gaultier Le Male Elixir Absolu (Tester) · 8435415102384 | ~$244 | 200 mL | New card |
| Burberry Goddess Intense · 3616304967122 | ~$185 | 100 mL | New card |
| Coach Dreams Sunset · 3386460123518 | ~$132 | 90 mL | New card |
| Dolce & Gabbana Dolce Shine · 8057971180042 | ~$140 | 75 mL | New card |
| Dolce & Gabbana The Only One Intense · 8057971186679 | ~$155 | 100 mL | New card |
| Katy Perry Mad Potion · 3607343820318 | ~$65 | 100 mL | New card |
| Katy Perry Purr · 3607349312459 | ~$65 | 100 mL | New card |
| Katy Perry Royal Revolution · 3607349843076 | ~$65 | 100 mL | New card |
| Maison Margiela Replica Lazy Sunday Morning · 3605521932464 | $170 | 100 mL | New card |
| Mont Blanc Signature · 3386460113595 | ~$130 | 90 mL | New card |
| Versace Yellow Diamond · 8011003804559 | ~$130 | 90 mL | New card |
| Jean Paul Gaultier Scandal · 8435415051828 | ~$145 | 100 mL | New card |
| Jean Paul Gaultier Le Beau Paradise Garden · 8435415091275 | ~$175 | 125 mL | New card |
| Giorgio Armani Armani Code · 3614273636582 | ~$150 | 125 mL | New card |
| Ralph Lauren Polo Red · 3605970416003 | ~$165 | 200 mL | New card |
| Moschino Toy Boy (Tester) · 8011003845163 | ~$130 | 100 mL | New card |
| Jean Paul Gaultier Scandal Elixir (Tester) · 8435415114141 | ~$200 | 80 mL | New card |
| Moschino Toy 2 Bubble Gum (Tester) · 8011003864515 | ~$110 | 100 mL | New card |
| Moschino Toy 2 Pearl (Tester) · 8011003878628 | ~$120 | 100 mL | New card |
| Versace Dylan Blue (Tester) · 8011003839148 | ~$150 | 100 mL | New card |
| Versace Eros Pour Femme (Tester) · 8011003823581 | ~$155 | 100 mL | New card |
| Mont Blanc Explorer · 3386460101042 | ~$130 | 100 mL | New card |
| Dolce & Gabbana Light Blue Summer Vibes · 8057971183500 | ~$140 | 100 mL | New card |
| Moschino Toy 2 Bubble Gum (Tester) · 8011003864508 | ~$110 | 100 mL | New card |
| Azzaro The Most Wanted Intense EDP · 3614273638852 | ~$155 | 100 mL | Existing card preserved |
| Versace Versace for Women · 8018365250260 | ~$105 | 100 mL | Existing card preserved |

## Evidence and uncertainty

Lazy Sunday Morning was checked on the [official US product page](https://www.maisonmargiela-fragrances.us/fragrances/replica-eau-de-toilette/replica-lazy-sunday-morning/MM009.html). ProductGroup/hasVariant JSON-LD associates GTIN 3605521932464 with the 100 mL EDT bottle and USD 170; visible product-price metadata agrees. The official description names lily of the valley, white musks, iris and ambrette seeds.

The other 31 new retail references are clearly marked estimates with basis and reference-size assumptions. They are not represented as newly verified prices. Use 100 mL when available; otherwise estimate the largest standard bottle (e.g. 90 mL Coach/Mont Blanc Signature/Yellow Diamond, 75 mL Dolce Shine, 125 mL Le Beau/Paradise Garden, 200 mL Elixir Absolu/Polo Red). These size assumptions retain review notes where current official sizes could not be quickly confirmed. Testers use the normal retail bottle, never tester resale prices. No costs, old Product.retailPrice, auction prices or discount listings determine the estimates.

The 29 other note cards are editorial drafts with `source: ai_draft` and `check: true`; their interpretation and review flags remain visible. Explicit variant distinctions include Dylan Blue **female EDP**, Scandal **male EDT** versus Scandal Elixir **female Parfum**, Light Blue Summer Vibes **female EDT**, Coach Signature **male EDT**, and two distinct Bubble Gum tester barcodes.

Azzaro’s renamed title says Intense EDP while its stored concentration/barcode/notes point to Parfum. This patch keeps the identity and notes unchanged and attaches an explicitly estimated reference for the stored Parfum concentration, with an operator-review explanation. The Versace Women rename also contains a trailing brand space; its same barcode/concentration pair is explicitly reviewed, without global name/whitespace normalization.

The per-product metadata/basis is in [intake-enrichment-jan1.json](intake-enrichment-jan1.json). The test fixture projects only identities, stock, notes and retail references; the complete operational upload is not committed.

## Production Apply / Resume

After this PR is merged and deployed, open **https://amoruh.com/internal/catalog-retail-coverage** while signed in:

1. Select **Refresh preview** and confirm version `2027-01-01-v1`. Against the supplied export, expect 32 pending product updates, 30 added note cards, and 0 projected missing retail prices.
2. Select **Apply / resume all batches**. The supplied catalog completes in two safe batches: 25 + 7 products.
3. Refresh until 0 pending products and 0 missing retail prices, then refresh Go Live to load saved notes/prices. Estimates display `~`.

Preview is read-only. Each apply compares the whole current catalog inside the existing metadata-only CAS, so a concurrent stock/cost edit cannot be overwritten. Re-running a completed batch is a no-op. New/renamed products added after the supplied export stay outside the exact reviewed scope.

## Validation

The January 1 regression executes actual metadata Lua against local fake Redis: full 518-product totals, all prior 447 recipes unchanged, two renamed identity pairs, notes/manual/verified preservation, variant/reference-size/tester rules, estimate rendering, exact-identity refusal, protected stock/cost/sales/receipts/reservation sentinels, 25 + 7 resumable batches and no-op replay. Historical snapshot regressions use their snapshot dates so the 30-day verification policy is tested deterministically.
