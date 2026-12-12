import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import seed from "../data/products.json";
import fixture from "./fixtures/intake-enrichment-dec10.json";
import type { Product } from "../src/lib/types";
import { getLiveNotesView } from "../src/lib/live-notes";
import { LiveNotesCard } from "../src/components/LiveNotesCard";
import {
  findFragrances,
  buildFinderText,
  withCurrentFinderProduct,
  parseFinderIntent,
} from "../src/lib/fragrance-finder";
const original = fixture.find((p) => p.id === "p_1793929835988_jheka2")!;
const chrome = {
  ...seed[0],
  ...original,
  inventory: 3,
  gender: "men",
  status: "active",
  topNotes: [],
  middleNotes: [],
  baseNotes: [],
  sellingKeyNotes: [],
  sellingScentProfile: [],
} as Product;
function p(id: string, notes: string[], vibe: string, bestFor = ""): Product {
  return {
    ...seed[0],
    id,
    name: id,
    brand: "Fixture",
    inventory: 2,
    status: "active",
    gender: "unisex",
    topNotes: [],
    middleNotes: [],
    baseNotes: [],
    fragranceNotes: [],
    sellingKeyNotes: [],
    sellingScentProfile: [],
    liveNotes: {
      keyNotes: notes,
      vibe,
      bestFor,
      source: "manual",
      updatedAt: "2026-12-12",
    },
  };
}
const card = renderToStaticMarkup(
  createElement(LiveNotesCard, { product: chrome }),
);
assert.ok(
  card.includes("Fresh, clean, easy"),
  "same actual card renders the production example",
);
assert.equal(getLiveNotesView(chrome)!.vibe, "Fresh, clean, easy");
for (const query of [
  "fresh",
  "FRESH",
  " Fresh,  ",
  "fresh clean",
  "green APP",
  "summer",
  "apple",
])
  assert.ok(
    findFragrances([chrome], query).results.some(
      (r) => r.product.id === chrome.id,
    ),
    query + " must search the same canonical text",
  );
// The old matcher gives each alias the SAME score as the literal Fresh vibe.
// 15 earlier-brand aliases hide Chrome entirely in the first ten results.
const aliasCrowd = Array.from({ length: 15 }, (_, i) => ({
  ...p("Alias " + i, [], "Aromatic"),
  brand: "Aardvark",
}));
const crowded = findFragrances([...aliasCrowd, chrome], "fresh");
assert.equal(
  crowded.results[0].product.id,
  chrome.id,
  "literal Fresh vibe beats broad aromatic alias, never alphabetically buried",
);
assert.equal(crowded.totalMatches, 16);
// Literal matches can also exceed one page: no silent loss after the top ten.
const exactCrowd = Array.from({ length: 15 }, (_, i) => ({
  ...p("Exact " + i, [], "Fresh"),
  brand: "Aardvark",
}));
const first = findFragrances([...exactCrowd, chrome], "fresh"),
  second = findFragrances([...exactCrowd, chrome], "fresh", { offset: 10 });
assert.equal(first.totalMatches, 16);
assert.ok(!first.results.some((r) => r.product.id === chrome.id));
assert.ok(second.results.some((r) => r.product.id === chrome.id));
assert.equal(second.offset, 10);
assert.equal(
  new Set([...first.results, ...second.results].map((r) => r.product.id)).size,
  16,
);
assert.equal(
  findFragrances([...exactCrowd, chrome], "fresh", {
    preferredProductId: chrome.id,
  }).results[0].product.id,
  chrome.id,
  "displayed Chrome wins equal-score ties on the first page",
);
// Available stock is authoritative; status/secondary counters cannot veto it.
const staleLabel = {
  ...chrome,
  status: "sold_out" as const,
  quantity: 0,
  stock: 0,
  onHand: 0,
};
assert.equal(findFragrances([staleLabel], "fresh").results.length, 1);
assert.equal(
  findFragrances([{ ...chrome, inventory: 0 }], "fresh").results.length,
  0,
  "fully reserved available=0 remains excluded",
);
const stale = {
  ...chrome,
  inventory: 0,
  liveNotes: { ...chrome.liveNotes!, vibe: "Old unknown vibe" },
};
const current = withCurrentFinderProduct([stale], chrome, 2);
assert.equal(
  findFragrances(current, "fresh").results[0].product.inventory,
  2,
  "use exact displayed card and authoritative session available count",
);
assert.equal(stale.inventory, 0);
assert.equal(stale.liveNotes.vibe, "Old unknown vibe");
assert.equal(
  findFragrances(withCurrentFinderProduct([chrome], chrome, 0), "fresh").results
    .length,
  0,
  "never recommend current physical on-hand as reserved available",
);
const vanilla = p(
  "Vanilla fixture",
  ["Vanilla"],
  "Sweet",
  "Winter · date night",
);
const oud = p("Oud fixture", ["Agarwood"], "Woody", "Fall · date night");
const rose = p("Rose fixture", ["Rose"], "Floral", "Summer");
assert.equal(
  findFragrances([vanilla, oud], "vanilla").results[0].product.id,
  vanilla.id,
);
assert.equal(
  findFragrances([vanilla, oud], "oud").results[0].product.id,
  oud.id,
);
assert.equal(findFragrances([rose], "rose").results.length, 1);
assert.ok(
  findFragrances([chrome, vanilla], "summer").results.some(
    (r) => r.product.id === chrome.id,
  ),
);
assert.ok(
  findFragrances(
    [vanilla, oud],
    "oud for date night",
  ).results[0].reasons.includes("date night"),
);
assert.ok(
  findFragrances(
    [chrome],
    "fresh men's summer scent",
  ).results[0].reasons.includes("Men"),
);
assert.deepEqual(parseFinderIntent("fresh men’s summer scent").terms, []);
assert.ok(
  findFragrances(
    [{ ...vanilla, gender: "women" }],
    "sweet vanilla for women",
  ).results[0].reasons.includes("Women"),
);
assert.ok(
  findFragrances(
    [chrome, p("Fruit", ["Pear"], "Fruity")],
    "something fruity and fresh",
  ).results.some((r) => r.product.id === chrome.id),
  "OR matching, not every preference required",
);
// Known intent words must search ALL canonical/legacy locations, not a special bucket.
for (const field of ["name", "brand", "concentration"] as const) {
  const target = { ...p("plain", [], ""), [field]: "Summer" };
  assert.equal(findFragrances([target], "summer").results.length, 1, field);
}
for (const field of [
  "sellingKeyNotes",
  "sellingScentProfile",
  "fragranceNotes",
  "topNotes",
  "middleNotes",
  "baseNotes",
] as const) {
  const target = {
    ...p("plain", [], ""),
    liveNotes: undefined,
    [field]: ["Vanilla"],
  };
  assert.equal(findFragrances([target], "vanilla").results.length, 1, field);
}
const fallback = {
  ...p("fallback", [], ""),
  liveNotes: undefined,
  sellingKeyNotes: ["Apple"],
  sellingScentProfile: ["Fresh, clean, easy"],
};
assert.equal(buildFinderText(fallback).profile.includes("fresh"), true);
assert.equal(findFragrances([fallback], "fresh").results.length, 1);
const inBestFor = p("bestFor", [], "", "Fresh summer daytime");
assert.equal(
  findFragrances([inBestFor], "fresh").results.length,
  1,
  "recognized fresh token also searches bestFor",
);
const updated = {
  ...chrome,
  liveNotes: {
    ...chrome.liveNotes!,
    vibe: "Vanilla, warm",
    keyNotes: ["Vanilla"],
  },
  sellingKeyNotes: [],
  sellingScentProfile: [],
  fragranceNotes: [],
};
assert.equal(
  findFragrances([updated], "vanilla").results.length,
  1,
  "no cached stale index after edit",
);
console.log(
  "Canonical Finder regression: real Chrome Legend card Fresh, clean, easy→fresh; crowded exact-vs-alias ranking; complete paginated matches; authoritative available stock vs stale sold_out/secondary fields/current snapshots; canonical/legacy fields, normalized phrases, vanilla/oud/rose/apple/summer, OR multiword and natural intent passed.",
);
