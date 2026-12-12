import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import seed from "../data/products.json";
import production from "./fixtures/finder-chrome-production-dec12.json";
import { LiveNotesCard } from "../src/components/LiveNotesCard";
import {
  findFragrances,
  withCurrentFinderProduct,
} from "../src/lib/fragrance-finder";
import type { Product } from "../src/lib/types";
// Preserve the real status, availability and LIVE Notes. No force-active override.
const products = production.map((p) => ({ ...seed[0], ...p })) as Product[];
assert.equal(products.length, 3);
assert.ok(products.every((p) => p.status === "draft"));
assert.deepEqual(
  products.map((p) => p.inventory),
  [1, 17, 0],
);
const snapshot = JSON.stringify(products);
const fresh = findFragrances(products, "fresh");
assert.equal(
  fresh.results.length,
  2,
  "both stocked draft Chrome variants must be searchable",
);
for (const p of products) {
  const card = renderToStaticMarkup(
    createElement(LiveNotesCard, { product: p }),
  );
  assert.ok(card.includes("Fresh, clean, easy"));
  assert.equal(
    fresh.results.some((r) => r.product.id === p.id),
    p.inventory > 0,
  );
  if (p.inventory > 0) {
    for (const q of [
      "fresh",
      "FRESH",
      "apple",
      "summer",
      "fresh men's summer scent",
    ]) {
      assert.ok(
        findFragrances(products, q, { preferredProductId: p.id }).results.some(
          (r) => r.product.id === p.id,
        ),
        p.size + " " + q,
      );
    }
  }
}
assert.equal(
  findFragrances(products, "fresh", { inStockOnly: false }).results.length,
  3,
  "stock toggle also supports zero-stock draft identities",
);
const archived = { ...products[1], status: "archived" as const };
assert.equal(findFragrances([archived], "fresh").results.length, 0);
assert.equal(
  findFragrances([archived], "fresh", { inStockOnly: false }).results.length,
  0,
);
assert.equal(
  findFragrances([{ ...products[1], inventory: 0 }], "fresh").results.length,
  0,
  "fully reserved available stock is still excluded",
);
assert.equal(
  JSON.stringify(products),
  snapshot,
  "no product status or inventory writes",
);
assert.equal(
  findFragrances(withCurrentFinderProduct([products[1]], archived, 17), "fresh")
    .results.length,
  0,
  "current archived status cannot be replaced by a catalog draft",
);
assert.equal(
  findFragrances(withCurrentFinderProduct([archived], products[1], 17), "fresh")
    .results.length,
  0,
  "archived catalog status remains protected",
);
console.log(
  "Production Chrome draft regression: exact 75 mL/1 and 4.2 oz/17 draft records match fresh; 3.4 oz/0 excluded; same card notes, natural intents, archived and reservation guards, and immutable catalog passed.",
);
