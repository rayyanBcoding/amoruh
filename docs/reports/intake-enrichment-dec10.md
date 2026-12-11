# December 10 intake enrichment

Prepared from the user-supplied `Pasted text.txt` full catalog export, containing **447 products**, including sold-out listings. This is a metadata manifest update for the existing exact-identity, resumable enrichment path. No production data was applied or deployed.

## Scope

Add **37 recipes** for newly received product identities: 36 currently in stock and one sold-out Givenchy Pi tester. All 37 lack saved notes and retail references in the supplied export. The previous **410 recipes are preserved exactly**, including all existing good notes and priced verified/manual references. Only `liveNotes` and `retailReference` may change through the existing protected metadata CAS; inventory, costs, `Product.retailPrice`, receipts, intake matching, SaleRecords and LIVE sessions stay untouched.

| Metric | Export before | Projected after Apply / Resume |
| --- | ---: | ---: |
| Total products | 447 | 447 |
| In stock | 241 | 241 |
| With LIVE Notes | 408 | **445** |
| Missing / unresolved notes | 39 | **2** |
| Verified retail | 42 | **43** |
| Estimated retail | 368 | **404** |
| Manual retail | 0 | **0** |
| Missing retail number | 37 | **0** |

New subset: 37 note blocks and 37 retail references (**1 verified / 36 estimated**). Estimates display `~` and explicitly describe reference size and assumptions. They are editorial named-line/brand-tier retail estimates, not claimed verified MSRP, discount/auction prices, costs, selling prices, legacy Product.retailPrice or foreign-currency conversions. Unsourced quick-note compositions remain `ai_draft` with `check: true`. Vibe and season/occasion advice is editorial.

Per-product identities, prices, note summaries, interpretation and evidence are in [intake-enrichment-dec10.json](intake-enrichment-dec10.json). The test fixture contains only product identity, stock, notes and retail reference metadata; the complete uploaded operational export is not committed.

## Evidence and identity distinctions

- **Versace Eros Flame EDP 100 mL:** [official US canonical product](https://www.versace.com/us/en/men/accessories/fragrances-body-care/eros-flame/eros-flame-edp-100-ml-red/R741010-R100MLS_RNUL.html), Product JSON-LD explicitly names Eros Flame EDP 100 mL and USD **$149.00**, in stock. A misleading requested URL slug resolved to this Flame product; the returned product identity and canonical URL, not the slug, determine the observation. No such price was assigned to Najim or Energy.
- **Lattafa Qaed Al Fursan:** [official profile](https://lattafa.com/product/qaed-al-fursan/) lists pineapple/saffron, jasmine/fir balsam and oud/cedar/amber. This is original Fursan, not Unlimited. Official AED pricing is not converted or represented as USD verified retail; its USD value remains an estimate.
- **Lattafa Berry On Top:** [official profile](https://lattafa.com/product/berry-on-top-give-me-gourmand/) lists strawberry/Chantilly cream, cooked sugar/strawberry jam/white flowers and musk/vanilla. This is not Cookie Crave or Choco Overdose. Its USD retail remains an estimate.
- **Hero Parfum Intense** remains distinct from Hero Parfum/EDP/EDT; **Eros Najim Parfum** remains distinct from Eros EDT/EDP and Energy. Draft review flags remain visible; catalog names and concentrations are not renamed.
- **Brit for Her EDT** is not the men's Brit EDT or women's EDP. **Versace (W) EDP** is the women's fragrance, not men's Pour Homme. **Gentleman Only** and **Gentleman Intense EDT** receive distinct summaries.
- **Reference sizing:** 100 mL full-size where available, even when stock is smaller. Where no standard 100 mL is assumed, use the estimated largest standard bottle: Fursan/Dark Leather 90 mL, Safari/Daisy Eau So Fresh 125 mL, Light Blue men's EDT/Bright Crystal EDT 200 mL, Dolce Garden/Lily/Rose and Blue Jeans 75 mL, Yellow Diamond 90 mL and Berry On Top 75 mL. These unverified standard-size assumptions are disclosed and can be corrected by the operator; stock sizes never change.
- **Four gift sets:** K 2PC, 1 Million 2PC, Pink Woods 3PC and Divine 2PC receive estimated whole-set values based on the named main fragrance and declared main-bottle size. Companion contents and sizes are not invented. Set notes describe the main fragrance only.
- **Testers:** use normal retail bottle pricing; identical Daisy Eau So Fresh retail/tester summaries match, while identities remain independently bound.

Two earlier unresolved notes remain: Carrera Jeans Original White Donna tester (`8050612932130`) and Guess Seductive Desire 4PC Set (`085715350930`). Both already have retail numbers. Their uncertain compositions were not invented.

## Apply / Resume

After merge and a normal authorized deployment, sign in and open:

**https://amoruh.com/internal/catalog-retail-coverage**

1. **Refresh preview.** Confirm API batch version `2026-12-10-v1`. Against this exact export, expect **37 pending products**, 445 projected note cards and **0 projected missing retail prices**.
2. Click **Apply / resume all batches**. The existing path saves at most 25 changed products per batch: this snapshot requires **25 + 12**.
3. Confirm **0 pending** and **0 missing retail prices**. Refresh Go Live to reload saved metadata.

Safe to stop/resume/rerun; an already saved recipe is skipped. The full-catalog CAS prevents a concurrent inventory change from being overwritten. New or renamed products added after this snapshot require their own reviewed identities, not another variant's recipe. Existing notes and protected verified/manual prices always win.

## Validation

`test-intake-enrichment-dec10.tsx` checks the complete sanitized 447-product snapshot, all 37 new identities (including sold-out Pi), prior-410 manifest SHA-256 preservation, notes/reference validity, variant/set/reference-size distinctions, `~` display, existing manual/verified preservation, unknown identity refusal, input immutability, two actual-Lua metadata batches, accounting/receiving/session sentinels and no-op replay. Previous intake and entire-catalog coverage regressions, TypeScript, targeted ESLint and production build are also run.
