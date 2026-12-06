# December 6, 2026 intake enrichment

Prepared from the user-provided full-catalog export `amoruh-current-catalog (1).json` (410 products). This is a reviewed manifest update for the existing metadata-only, exact-identity Apply / Resume path. No live data has been applied and no deployment is performed by this PR.

## Scope and projected results

Append 49 recipes for the 49 newly added product IDs; preserve the first 361 recipes exactly. All 49 new entries lack saved LIVE Notes and retail references in the supplied export. Include their five sold-out records as well as 44 in-stock records. Catalog identities, quantities and prices outside the two enrichment fields are not edited.

| Metric | Export before | Projected after Apply / Resume |
| --- | ---: | ---: |
| Total products | 410 | 410 |
| Products with LIVE Notes | 359 | 408 |
| Missing / unresolved notes | 51 | 2 |
| Verified retail | 34 | 42 |
| Estimated retail | 327 | 368 |
| Manual retail | 0 | 0 |
| Missing retail number | 49 | **0** |
| In-stock products | 217 | 217 |

The new subset receives 49 note blocks and 49 retail references: 8 verified / 41 estimated. Estimates display `~`; they are named-line/brand-tier regular retail estimates, not claimed exact MSRPs. They do not come from AMORUH retailPrice, product costs, auction results, discount stores, or exchange-rate conversions. Unsourced note summaries are explicitly `ai_draft` with `check: true`; season/occasion suggestions are editorial. Existing good notes, review flags and priced verified/manual references are preserved by the unchanged planner.

Full per-product notes, prices, sizes, research links, and identity interpretations: [intake-enrichment-dec6.json](intake-enrichment-dec6.json).

## Verified USD observations

Checked December 6, 2026; 100 mL normal retail sprays, even when stock is a smaller bottle. Subscription/promotion/refill prices excluded.

| Fragrance | Regular USD reference | Source |
| --- | ---: | --- |
| Burberry Brit for Him EDT | $112 | [Burberry](https://us.burberry.com/burberry-brit-for-him-eau-de-toilette-100ml-p34547231) |
| Burberry Goddess Parfum | $204 | [Burberry](https://us.burberry.com/burberry-goddess-parfum-100ml-p40851871) |
| Burberry Her EDT | $155 | [Burberry](https://us.burberry.com/her-eau-de-toilette-100ml-p40826261) |
| Burberry for Women EDP | $148 | [Burberry](https://us.burberry.com/burberry-for-women-eau-de-parfum-100ml-p34547001) |
| Burberry Touch for Men EDT | $112 | [Burberry](https://us.burberry.com/burberry-touch-eau-de-toilette-100ml-p34546231) |
| Versace Eros Energy EDP | $149 | [Ulta, selected 3.4 oz](https://www.ulta.com/p/eros-energy-eau-de-parfum-pimprod2048102?sku=2630388) |
| YSL MYSLF EDP | $170 | [Ulta, selected 3.3 oz](https://www.ulta.com/p/myslf-eau-de-parfum-with-fresh-accord-warm-woods-pimprod2040826?sku=2614198) |
| Afnan Supremacy Gold EDP | $50 | [Afnan USA](https://us.afnan.com/products/supremacy-gold) |

Her EDT and Touch EDT brand listings currently say unavailable/coming soon but still state their regular 100 mL price. Afnan's product variant JSON confirms 5000 cents with no compare-at discount; “Sale price” in the theme is not treated as proof of a promotional reduction.

## Important identity distinctions

- **Kingdom, barcode 6290360598352:** the women's fragrance, confirmed by a [barcode-specific listing](https://www.jomashop.com/lattafa-ladies-the-kingdom-edp-spray-3-4-oz-fragrances-6290360598352.html) and [Lattafa's women's profile](https://lattafa.com/product/kingdom-women/). Use pear/peony/praline/tonka/vanilla rather than the men's tobacco profile. Do not rename the catalog product.
- **CK Bee (Tester), 3616303322588:** interpreted as CK Be EDT using the [barcode-specific listing](https://www.jomashop.com/calvin-klein-unisex-ck-be-edt-spray-3-4-oz-tester-fragrances-3616303322588.html); spelling stays unchanged.
- **Goddess Parfum:** raspberry/vanilla/suede, distinct from Goddess EDP. **Her EDT:** green pear/peony, distinct from Her EDP. No copying a nearby concentration's recipe.
- **The One, 8056669925873:** newer men's EDP presentation, with orange/grapefruit/clary-sage/tobacco profile supported by the [barcode-linked product page](https://www.edgars.co.za/collections/beauty-new-in/products/d-g-the-one-pour-homme-edp-42840601-50ml). Not the women's fragrance.
- **Layali 6295124026249:** the 50 mL EDP spray, confirmed by the [barcode-specific description](https://www.vperfumes.com/news.php/product/swiss-arabian-layali-edp-for-women-50ml); do not price as 15 mL perfume oil or Layali Rouge.
- **Golden Delicious mist:** use the 250 mL mist reference, not the EDP. **Gift sets:** use explicitly estimated bundle values, with unknown companion sizes left unknown.
- **Reference size:** 100 mL where it exists. Intenso uses 200 mL, Dark Blue/Deep Red 75 mL, Lady Million 200 mL, La Fleur 150 mL, and Layali 50 mL as reviewed standard-size fallbacks. Estimates explicitly disclose these assumptions. Stock sizes are preserved.
- **Daisy mini sets:** barcode 3616303428174 is the Daisy/Perfect/Daisy Love/Eau So Fresh assortment; barcode 3616307084468 is a different assortment. For the latter, sources agree on Perfect, Eau So Fresh and Daisy Wild but disagree on the fourth vial. Notes list only the three common named scents, with a review flag and packaging-confirmation note. The bundle still receives an estimated retail number.
- **New Brand:** use broad supported accords and retain review flags where ingredient lists conflict. No precise invented note pyramid.

The two pre-existing unresolved note recipes are Carrera Jeans Original White Donna tester (8050612932130) and Guess Seductive Desire 4PC Set. No unsupported compositions were invented for them; both already have retail numbers.

## Apply / Resume

After merging and deploying through the normal process, while signed in open:

`https://amoruh.com/internal/catalog-retail-coverage`

1. Click **Refresh preview** and confirm batch `2026-12-06-v1` (the API result version). With the exact supplied snapshot, expect 49 pending products and 0 projected missing retail prices.
2. Click **Apply / resume all batches**. The existing path saves at most 25 changed products per batch; the snapshot takes two batches (25 + 24).
3. Confirm 0 pending products and 0 missing retail prices; refresh Go Live to load saved notes/references. New products added since this export require a later identity-reviewed recipe.

Safe to stop, resume or rerun. Whole-catalog CAS and protected-field assertions remain unchanged. No inventory, costs, Product.retailPrice, SaleRecords, receipts, matches or session state are modified by enrichment.

## Validation

- `scripts/test-intake-enrichment-dec6.tsx`: 49 identities, notes/reference validity, reviewed concentration/size/set distinctions, estimate display, sold-out scope, unchanged SHA-256 of all previous 361 recipes, two actual-Lua metadata batches, manual-note/price preservation, no-op replay and untouched inventory/receiving/sale/session sentinels.
- `scripts/test-retail-coverage.tsx`: existing 315-product policy regression, auth/version guards, resumability and concurrent inventory CAS protection.
- Dry run against the complete supplied export confirms only 49 changed products and the table above. TypeScript, targeted ESLint, diff checks and production build also pass.
