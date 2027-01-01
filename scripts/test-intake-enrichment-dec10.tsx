// Full uploaded catalog reduced to public identities/stock/notes/reference metadata.
// All mutations below use fake Redis running the actual metadata CAS script.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fixture from "./fixtures/intake-enrichment-dec10.json";
import evidence from "../docs/reports/intake-enrichment-dec10.json";
import { installFakeRedis } from "./support/fake-redis";
import {
  coverageRows,
  planRetailCoverage,
  coverageTotals,
  RETAIL_COVERAGE_VERSION,
} from "../src/lib/retail-coverage";
import {
  retailIdentity,
  retailReferenceError,
  retailPriceView,
} from "../src/lib/retail-reference";
import { getLiveNotesView, liveNotesError } from "../src/lib/live-notes";
import { RetailReferenceLine } from "../src/components/RetailReferenceLine";
import type { Product } from "../src/lib/types";
const fake = installFakeRedis();
async function main() {
  Date.now = () => Date.parse("2026-12-10T12:00:00Z");
  assert.ok(RETAIL_COVERAGE_VERSION >= "2026-12-10-v1");
  assert.ok(coverageRows.length >= 447);
  assert.equal(new Set(coverageRows.map((r) => JSON.stringify([r.productId, retailIdentity(r.identity)]))).size, coverageRows.length);
  assert.equal(
    createHash("sha256")
      .update(JSON.stringify(coverageRows.slice(0, 410)))
      .digest("hex"),
    "e24de5132570b93149913d1113f2a8ff2bc0bc5861f2ca3769abc01dca9e9022",
    "all previous410 recipes must remain byte-for-byte equivalent",
  );
  const products = fixture.map((p) => ({
    ...p,
    cost: 17.25,
    retailPrice: 999,
    gender: "unisex",
  })) as unknown as Product[];
  const input = JSON.parse(JSON.stringify(products)) as Product[];
  const added = products.filter((p) =>
    evidence.some((r) => r.productId === p.id),
  );
  assert.equal(added.length, 37);
  assert.equal(added.filter((p) => p.inventory === 0).length, 1);
  for (const p of added) {
    const row = coverageRows.find((r) => r.productId === p.id)!;
    assert.equal(retailIdentity(row.identity), retailIdentity(p));
    assert.equal(row.retailReference.identityKey, retailIdentity(p));
    assert.equal(retailReferenceError(row.retailReference, p.brand), null);
    assert.equal(liveNotesError(row.liveNotes), null);
    assert.ok(row.liveNotes!.keyNotes.length >= 3);
    assert.ok(row.liveNotes!.vibe && row.liveNotes!.bestFor);
    assert.equal(
      row.liveNotes!.source === "researched" || row.liveNotes!.check,
      true,
    );
  }
  assert.deepEqual(coverageTotals(products), {
    totalCatalogProducts: 447,
    productsWithLiveNotes: 408,
    verifiedRetail: 42,
    estimatedRetail: 368,
    manualRetail: 0,
    missingRetailPrice: 37,
    inStock: 241,
  });
  const all = planRetailCoverage(products, Infinity);
  assert.deepEqual(products, input, "planner never mutates the input");
  assert.equal(all.result.changedProducts, 37);
  assert.equal(all.result.changedNotes, 37);
  assert.equal(all.result.changedRetail, 37);
  assert.equal(all.result.unresolvedNotes.length, 2);
  assert.equal(all.result.missing.length, 0);
  assert.deepEqual(all.result.totals, {
    totalCatalogProducts: 447,
    productsWithLiveNotes: 445,
    verifiedRetail: 43,
    estimatedRetail: 404,
    manualRetail: 0,
    missingRetailPrice: 0,
    inStock: 241,
  });
  const strip = (p: Product) => {
    const { liveNotes: _n, retailReference: _r, ...rest } = p;
    void _n;
    void _r;
    return rest;
  };
  assert.deepEqual(all.products.map(strip), products.map(strip));
  for (let i = 0; i < 410; i++)
    assert.deepEqual(
      all.products[i],
      products[i],
      "existing products unchanged",
    );
  const bySku = (sku: string) => all.products.find((p) => p.sku === sku)!;
  assert.ok(
    getLiveNotesView(bySku("6291107455365"))!.keyNotes.includes("Pineapple"),
    "original Fursan is not Unlimited coconut",
  );
  assert.ok(
    getLiveNotesView(bySku("6290362349693"))!.keyNotes.includes(
      "Strawberry jam",
    ),
    "Berry On Top distinct from Cookie Crave/Choco Overdose",
  );
  assert.ok(
    getLiveNotesView(bySku("3616304966866"))!.keyNotes.includes("Leather"),
    "Hero Parfum Intense distinct from Hero EDT",
  );
  assert.ok(
    getLiveNotesView(bySku("8011003901579"))!.keyNotes.includes("Caramel"),
    "Najim distinct from Eros Energy",
  );
  assert.equal(bySku("3274875222868").inventory, 0, "sold-out Pi included");
  assert.equal(bySku("3614274158120").retailReference!.referenceSize, "90 mL");
  assert.equal(bySku("6291107455365").retailReference!.referenceSize, "90 mL");
  assert.equal(bySku("8057971180370").retailReference!.referenceSize, "200 mL");
  assert.equal(bySku("8011003993802").retailReference!.referenceSize, "200 mL");
  assert.equal(bySku("3607342221161").retailReference!.referenceSize, "125 mL");
  assert.deepEqual(
    bySku("3607342221161").liveNotes,
    bySku("3607342221482").liveNotes,
    "tester and retail share only the same exact scent summary",
  );
  for (const p of added) {
    const enriched = all.products.find((x) => x.id === p.id)!;
    const html = renderToStaticMarkup(
      createElement(RetailReferenceLine, { product: enriched }),
    );
    assert.ok(!html.includes("Retail pending"));
    if (retailPriceView(enriched)!.status === "estimated")
      assert.ok(html.includes("~"));
    if (p.name.includes("Set"))
      assert.ok(
        enriched.retailReference!.referenceSize!.startsWith("Estimated"),
      );
  }
  const existing = {
    ...added[0],
    liveNotes: {
      keyNotes: ["Operator summary"],
      vibe: "Keep",
      bestFor: "Keep",
      source: "manual" as const,
      updatedAt: "2026-12-01",
    },
    retailReference: {
      ...all.products.find((p) => p.id === added[0].id)!.retailReference!,
      status: "manual" as const,
      priceCents: 7777,
      retailer: null,
      sourceUrl: null,
      manuallyEdited: true,
    },
  };
  assert.deepEqual(planRetailCoverage([existing], Infinity).products, [
    existing,
  ]);
  const verified = {
    ...existing,
    retailReference: all.products.find((p) => p.sku === "8011003845354")!
      .retailReference!,
  };
  verified.id = bySku("8011003845354").id;
  Object.assign(
    verified,
    coverageRows.find((r) => r.productId === verified.id)!.identity,
  );
  assert.deepEqual(
    planRetailCoverage([verified], Infinity).products,
    [verified],
    "existing verified price/notes preserved",
  );
  const renamed = {
    ...added[0],
    name: added[0].name + " Different concentration",
  };
  assert.equal(
    planRetailCoverage([renamed], Infinity).result.changedProducts,
    0,
  );
  assert.equal(
    planRetailCoverage(all.products, Infinity).result.changedProducts,
    0,
    "replay no-op",
  );
  await fake.set("amoruh:products", products);
  const sentinels = {
    "amoruh:sales:sentinel": {
      status: "provisional",
      quantity: 1,
      landedCostAtSale: 12,
    },
    "amoruh:intake:inventory_transactions": [
      { reason: "sale_reservation", quantityDelta: -1 },
    ],
    "amoruh:intake:po:sentinel": { status: "received", receivedQty: 4 },
    "amoruh:live:session_state:sentinel": { currentProductId: "unchanged" },
  };
  for (const [key, value] of Object.entries(sentinels))
    await fake.set(key, value);
  const { updateCatalogMetadata } =
    await import("../src/lib/product-metadata-db");
  let batches = 0;
  while (true) {
    const r = await updateCatalogMetadata((current) =>
      planRetailCoverage(current, 25),
    );
    batches++;
    if (r.pendingProducts === 0) break;
    assert.ok(batches < 4);
  }
  assert.equal(batches, 2);
  assert.deepEqual(await fake.get("amoruh:products"), all.products);
  for (const [key, value] of Object.entries(sentinels))
    assert.deepEqual(await fake.get(key), value);
  const version = await fake.get("amoruh:version");
  await updateCatalogMetadata((current) => planRetailCoverage(current, 25));
  assert.equal(await fake.get("amoruh:version"), version);
  console.log(
    "December10 intake:447 catalog;37 new recipes, 1 sold-out;445 notes,43 verified/404 estimated/0 manual/0 missing retail. Prior410 preserved; notes/manual/verified preservation, variant/set/reference sizes, estimate rendering, exact identity guard, 2 actual-Lua resumable metadata batches and no-op replay passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
