import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fixture from "./fixtures/intake-enrichment-jan1.json";
import recipes from "../docs/reports/intake-enrichment-jan1.json";
import { installFakeRedis } from "./support/fake-redis";
import {
  coverageRows,
  coverageTotals,
  planRetailCoverage,
  RETAIL_COVERAGE_VERSION,
} from "../src/lib/retail-coverage";
import {
  retailIdentity,
  retailPriceView,
  retailReferenceError,
} from "../src/lib/retail-reference";
import { getLiveNotesView, liveNotesError } from "../src/lib/live-notes";
import { RetailReferenceLine } from "../src/components/RetailReferenceLine";
import type { Product } from "../src/lib/types";
const fake = installFakeRedis();
async function main() {
  Date.now = () => Date.parse("2027-01-01T02:00:00Z");
  assert.equal(RETAIL_COVERAGE_VERSION, "2027-01-01-v1");
  assert.equal(coverageRows.length, 479);
  assert.equal(
    new Set(
      coverageRows.map((r) =>
        JSON.stringify([r.productId, retailIdentity(r.identity)]),
      ),
    ).size,
    479,
  );
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify(coverageRows.slice(0, 447)))
      .digest("hex"),
    "0b5b882f802d1feed473dccdfdb2902d212fdb6e5c0d6f41d2a2957503340494",
    "all prior 447 recipes remain unchanged",
  );
  const products = fixture.map((p) => ({
    ...p,
    cost: 17.25,
    retailPrice: 999,
    gender: "unisex",
    status: "draft",
  })) as unknown as Product[];
  const original = structuredClone(products);
  assert.deepEqual(coverageTotals(products), {
    totalCatalogProducts: 518,
    productsWithLiveNotes: 486,
    verifiedRetail: 35,
    estimatedRetail: 451,
    manualRetail: 0,
    missingRetailPrice: 32,
    inStock: 165,
  });
  const plan = planRetailCoverage(products, Infinity);
  assert.equal(plan.result.changedProducts, 32);
  assert.equal(plan.result.changedNotes, 30);
  assert.equal(plan.result.changedRetail, 32);
  assert.deepEqual(plan.result.totals, {
    totalCatalogProducts: 518,
    productsWithLiveNotes: 516,
    verifiedRetail: 36,
    estimatedRetail: 482,
    manualRetail: 0,
    missingRetailPrice: 0,
    inStock: 165,
  });
  assert.equal(plan.result.missing.length, 0);
  assert.equal(plan.result.unresolvedNotes.length, 2);
  assert.deepEqual(products, original, "planner is pure");
  const targetIds = new Set(recipes.map((r) => r.productId));
  const strip = (p: Product) => {
    const { liveNotes, retailReference, ...rest } = p;
    void liveNotes;
    void retailReference;
    return rest;
  };
  products.forEach((p, i) => {
    const next = plan.products[i];
    assert.deepEqual(strip(next), strip(p));
    if (!targetIds.has(p.id))
      assert.deepEqual(
        next,
        p,
        "existing complete and outside-manifest records are preserved",
      );
    if (p.liveNotes)
      assert.deepEqual(
        next.liveNotes,
        p.liveNotes,
        "existing good notes are preserved",
      );
    if (retailPriceView(p))
      assert.deepEqual(
        next.retailReference,
        p.retailReference,
        "usable saved prices are preserved",
      );
  });
  const newlyNoted = products.filter(
    (p) => !getLiveNotesView(p) && targetIds.has(p.id),
  );
  assert.equal(newlyNoted.length, 30);
  assert.equal(newlyNoted.filter((p) => p.inventory === 0).length, 2);
  for (const r of recipes) {
    const p = plan.products.find((p) => p.id === r.productId)!;
    assert.equal(retailIdentity(p), r.retailReference.identityKey);
    assert.equal(retailReferenceError(p.retailReference, p.brand), null);
    if (r.liveNotes) {
      assert.equal(liveNotesError(p.liveNotes), null);
      assert.ok(getLiveNotesView(p)?.vibe);
      assert.ok(getLiveNotesView(p)?.bestFor);
      assert.ok(p.liveNotes!.source === "researched" || p.liveNotes!.check);
    }
    if (r.retailReference.status === "estimated")
      assert.ok(
        renderToStaticMarkup(
          createElement(RetailReferenceLine, { product: p }),
        ).includes("~"),
      );
  }
  const bySku = (sku: string) => plan.products.find((p) => p.sku === sku)!;
  assert.equal(bySku("3605521932464").retailReference!.status, "verified");
  assert.equal(bySku("3605521932464").retailReference!.priceCents, 17000);
  assert.equal(bySku("8435415102384").retailReference!.referenceSize, "200 mL");
  assert.equal(bySku("8435415017220").retailReference!.referenceSize, "125 mL");
  assert.equal(bySku("3386460123518").retailReference!.referenceSize, "90 mL");
  assert.ok(
    bySku("8011003839148").liveNotes!.keyNotes.includes("Granny Smith apple"),
    "Dylan Blue EDP female identity cannot inherit male EDT notes",
  );
  assert.ok(
    bySku("8057971183500").liveNotes!.keyNotes.includes("Peach"),
    "Summer Vibes female EDT variant",
  );
  assert.deepEqual(
    bySku("8011003864515").liveNotes,
    bySku("8011003864508").liveNotes,
    "both tester SKUs get the same reviewed fragrance notes, preserving their distinct identities",
  );
  // Reviewed renamed identities coexist with historical recipes: no fuzzy alias fallback.
  for (const id of ["p_1795746083238_y5h7zs", "p_1796945211431_v276g8"]) {
    const variants = coverageRows.filter((r) => r.productId === id);
    assert.equal(variants.length, 2);
    for (const r of variants) {
      const p = {
        ...products.find((p) => p.id === id)!,
        ...r.identity,
        retailReference: undefined,
      };
      const next = planRetailCoverage([p], Infinity).products[0];
      assert.equal(next.retailReference!.identityKey, retailIdentity(p));
    }
  }
  const first = plan.products.find((p) => p.sku === "3386460086332")!;
  const manual = {
    ...first,
    retailReference: {
      ...first.retailReference!,
      status: "manual" as const,
      priceCents: 7777,
      manuallyEdited: true,
    },
    liveNotes: {
      ...first.liveNotes!,
      source: "manual" as const,
      keyNotes: ["Keep operator notes"],
    },
  };
  assert.deepEqual(planRetailCoverage([manual], Infinity).products, [manual]);
  const verified = { ...plan.products.find((p) => p.sku === "3605521932464")! };
  assert.deepEqual(planRetailCoverage([verified], Infinity).products, [
    verified,
  ]);
  const renamed = {
    ...products.find((p) => p.sku === "3386460086332")!,
    name: "Different unreviewed flanker",
  };
  assert.equal(
    planRetailCoverage([renamed], Infinity).result.changedProducts,
    0,
  );
  assert.equal(
    planRetailCoverage(plan.products, Infinity).result.changedProducts,
    0,
    "replay no-op",
  );
  await fake.set("amoruh:products", products);
  const sentinels = {
    "amoruh:sales:sentinel": { status: "provisional", price: 27, quantity: 1 },
    "amoruh:intake:inventory_transactions": [
      { quantityDelta: -1, reason: "sale_reservation" },
    ],
    "amoruh:intake:pos": [{ status: "received", receivedQty: 10 }],
    "amoruh:live:reserved_sales:sentinel": { quantity: 1 },
    "amoruh:live:reconcile_binding:sentinel": { roomId: "untouched" },
  };
  for (const [k, v] of Object.entries(sentinels)) await fake.set(k, v);
  const { updateCatalogMetadata } =
    await import("../src/lib/product-metadata-db");
  const batches: number[] = [];
  while (true) {
    const r = await updateCatalogMetadata((current) =>
      planRetailCoverage(current, 25),
    );
    batches.push(r.changedProducts);
    if (!r.pendingProducts) break;
    assert.ok(batches.length < 4);
  }
  assert.deepEqual(batches, [25, 7]);
  assert.deepEqual(await fake.get("amoruh:products"), plan.products);
  for (const [k, v] of Object.entries(sentinels))
    assert.deepEqual(await fake.get(k), v);
  const version = await fake.get("amoruh:version");
  await updateCatalogMetadata((current) => planRetailCoverage(current, 25));
  assert.equal(await fake.get("amoruh:version"), version);
  console.log(
    "Jan1 enrichment:518 catalog;30 new note cards and32 usable retail references;516 notes,36 verified/482 estimated/0 manual/0 missing retail;2 pre-existing unresolved notes preserved. Exact renamed aliases, all447 historical recipes, saved/manual/verified data, variant/size/tester rules, two actual-Lua resumable metadata batches, protected stock/cost/sales/receipt fields and no-op replay passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
