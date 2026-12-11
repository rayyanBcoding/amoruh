import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import seed from "../data/products.json";
import type { Product } from "../src/lib/types";
import { findFragrances, parseFinderIntent } from "../src/lib/fragrance-finder";
import { installFakeRedis } from "./support/fake-redis";
const fake = installFakeRedis();
function product(
  id: string,
  notes: string[],
  vibe: string,
  gender: Product["gender"] = "women",
  inventory = 2,
): Product {
  return {
    ...seed[0],
    id,
    name: id,
    brand: "AMORUH fixture",
    sku: id,
    barcode: id,
    inventory,
    status: "active",
    gender,
    projection: "Moderate",
    lootPrice: 0,
    cost: 1,
    retailPrice: 999,
    topNotes: [],
    middleNotes: [],
    baseNotes: [],
    fragranceNotes: [],
    sellingKeyNotes: [],
    sellingScentProfile: [],
    liveNotes: {
      keyNotes: notes,
      vibe,
      bestFor: "Fall/winter · dates, evening",
      source: "manual",
      updatedAt: "2026-12-11",
    },
  } as Product;
}
async function main() {
  const both = product(
    "Coffee Vanilla",
    ["Vanilla", "Coffee"],
    "Sweet, gourmand",
  );
  const one = product("Just Vanilla", ["Vanilla"], "Soft");
  const fresh = product(
    "Fresh Man",
    ["Bergamot", "Marine notes"],
    "Fresh, aquatic",
    "men",
  );
  fresh.liveNotes!.bestFor = "Summer · office, daytime";
  const oud = product("Oud", ["Agarwood", "Saffron"], "Woody", "unisex");
  const out = product("Sold out vanilla", ["Vanilla"], "Sweet", "women", 0);
  const archived = { ...both, id: "archived", status: "archived" as const };
  const blank = product("No notes", [], "");
  blank.liveNotes = undefined;
  const strong = { ...oud, id: "Strong oud", projection: "Strong" };
  const reference = product(
    "Baccarat Rouge 540",
    ["Saffron", "Jasmine", "Amber"],
    "Woody, amber",
    "unisex",
    0,
  );
  const similar = product(
    "Local Saffron",
    ["Saffron", "Amber"],
    "Woody",
    "unisex",
  );
  const input = [
    one,
    both,
    fresh,
    oud,
    out,
    archived,
    blank,
    strong,
    reference,
    similar,
  ];
  const query = (q: string) => findFragrances(input, q);
  assert.equal(
    query("vanilla").results[0].product.id,
    both.id,
    "single exact note deterministically sorted",
  );
  assert.equal(
    query("vanilla coffee").results[0].product.id,
    both.id,
    "multiple matching notes rank above one",
  );
  assert.deepEqual(
    query("fresh men").results.map((r) => r.product.id),
    [fresh.id],
  );
  assert.equal(query("sweet women").results[0].product.id, both.id);
  assert.ok(
    query("oud").results.some((r) => r.product.id === oud.id),
    "agarwood alias",
  );
  assert.ok(query("date night").results.some((r) => r.product.id === both.id));
  assert.deepEqual(
    query("office fragrance men").results.map((r) => r.product.id),
    [fresh.id],
  );
  assert.equal(query("fresh summer men").results[0].product.id, fresh.id);
  assert.ok(
    query("strong projection").results.every((r) => r.product.id === strong.id),
  );
  assert.ok(
    query("not too sweet").results.every(
      (r) =>
        !r.reasons.includes("sweet") &&
        !["Coffee Vanilla", "Just Vanilla"].includes(r.product.id),
    ),
  );
  assert.deepEqual(parseFinderIntent("not too sweet").profiles, []);
  assert.deepEqual(parseFinderIntent("coffee vanilla women under $40").notes, [
    "vanilla",
    "coffee",
  ]);
  assert.equal(
    parseFinderIntent("coffee vanilla women under $40").priceCeiling,
    40,
  );
  assert.ok(
    query("vanilla under $40").messages.some((m) =>
      m.includes("No price ceiling was applied"),
    ),
  );
  assert.deepEqual(
    query("vanilla under $40").results,
    query("vanilla").results,
    "cost/retail/legacy zero lootPrice never used as winning bid",
  );
  assert.equal(query("under $40").results.length, 0);
  assert.ok(!query("vanilla").results.some((r) => r.product.inventory <= 0));
  assert.ok(
    !findFragrances(input, "vanilla", { inStockOnly: false }).results.some(
      (r) => r.product.status === "archived",
    ),
  );
  assert.ok(
    findFragrances(input, "vanilla", { inStockOnly: false }).results.some(
      (r) => r.product.id === out.id,
    ),
  );
  assert.equal(
    query("something like BR540").results[0].product.id,
    similar.id,
    "sold-out reference can inform in-stock alternatives",
  );
  assert.ok(
    query("something like BR540").results[0].reasons.includes("Shared saffron"),
  );
  assert.equal(query("like Sauvage").results.length, 0);
  assert.ok(
    query("like Sauvage").messages.some((m) => m.includes("not found")),
  );
  const ambiguous = [
    product("Sauvage EDT", ["Bergamot"], "Fresh", "men"),
    product("Sauvage Elixir", ["Cinnamon"], "Spicy", "men"),
  ];
  assert.equal(
    findFragrances(ambiguous, "like Sauvage").results.length,
    0,
    "ambiguous reference variants must not be guessed",
  );
  assert.ok(
    query("vanil").results.some((r) =>
      r.reasons.includes("vanil (partial scent text)"),
    ),
  );
  const exactConcentration = [
    { ...ambiguous[0], name: "Sauvage", concentration: "Eau de Toilette" },
    { ...ambiguous[1], name: "Sauvage", concentration: "Eau de Parfum" },
  ];
  assert.ok(
    findFragrances(exactConcentration, "like Sauvage EDP").reference?.includes(
      "Eau de Parfum",
    ),
  );
  const legacy = {
    ...blank,
    id: "legacy",
    sellingKeyNotes: ["Coffee"],
    sellingScentProfile: ["Gourmand"],
  };
  assert.equal(findFragrances([legacy], "coffee").results.length, 1);
  assert.equal(
    findFragrances(
      [{ ...legacy, sellingKeyNotes: [], topNotes: ["Coffee"] }],
      "coffee",
    ).results.length,
    1,
  );
  assert.equal(
    findFragrances(
      [{ ...legacy, sellingKeyNotes: [], fragranceNotes: ["Coffee"] }],
      "coffee",
    ).results.length,
    1,
  );
  assert.equal(
    findFragrances(
      [{ ...legacy, sellingKeyNotes: [], middleNotes: ["Coffee"] }],
      "coffee",
    ).results.length,
    1,
  );
  assert.equal(
    findFragrances(
      [{ ...legacy, sellingKeyNotes: [], baseNotes: ["Coffee"] }],
      "coffee",
    ).results.length,
    1,
  );
  const nameOnly = { ...blank, id: "name-only", name: "Vanilla Woods" };
  assert.equal(
    findFragrances([nameOnly], "vanilla").results[0].reasons[0],
    "vanilla (name/brand)",
  );
  assert.equal(
    findFragrances([nameOnly, both], "vanilla").results[0].product.id,
    both.id,
  );
  const noGender = { ...both, gender: undefined };
  assert.equal(
    findFragrances([noGender], "sweet women").results.length,
    0,
    "unknown audience is not inferred",
  );
  assert.ok(
    findFragrances([oud], "woody men").results.some((r) =>
      r.reasons.includes("Unisex"),
    ),
  );
  assert.equal(
    findFragrances([product("rosemary", ["Rosemary"], "")], "rose").results
      .length,
    0,
    "rose is not rosemary",
  );
  const unchanged = JSON.stringify(input);
  fake.written.clear();
  query("vanilla coffee");
  assert.equal(JSON.stringify(input), unchanged);
  assert.equal(fake.written.size, 0);
  const many = Array.from({ length: 1000 }, (_, i) => ({
    ...both,
    id: String(i),
  }));
  const start = performance.now();
  const bounded = findFragrances(many, "sweet vanilla women");
  assert.equal(bounded.results.length, 10);
  assert.ok(
    performance.now() - start < 1000,
    "local 1000-product search stays bounded",
  );
  // Actual reservation engine + existing Load Now endpoint: no mocked stock arithmetic.
  const live = await import("../src/lib/live-db"),
    core = await import("../src/lib/provisional-live");
  const p = { ...both, id: "reserved", inventory: 4 };
  await fake.set("amoruh:products", [p]);
  const session = await live.startLiveSession(
    "Finder safety",
    "Test",
    "provisional",
  );
  await fake.set(core.PL.sequence(session.id), 26);
  const { POST: select } = await import("../src/app/api/live/select/route");
  const stage = await select(
    new Request("http://localhost/api/live/select", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ productId: p.id }),
    }),
  );
  assert.equal(stage.status, 200);
  assert.equal((await live.getSessionState(session.id)).currentProductId, p.id);
  assert.equal(await core.currentAuctionNumber(session.id), 27);
  assert.equal((await core.committedSales(session.id)).length, 0);
  assert.equal((await core.inventoryAvailability(p.id)).available, 4);
  const sale = await live.goLiveRecordSale({
    sessionId: session.id,
    productId: p.id,
    quantity: 4,
    winningBid: 42,
    operator: "Test",
    idempotencyKey: "finder-reserve-all",
    expectedAuctionNumber: 27,
  });
  assert.deepEqual(await core.inventoryAvailability(p.id), {
    available: 0,
    reserved: 4,
    onHand: 4,
  });
  const actual = (await fake.get<Product[]>("amoruh:products"))!;
  assert.equal(
    findFragrances(actual, "vanilla").results.length,
    0,
    "fully reserved stock cannot be recommended despite physical on-hand",
  );
  await core.settleSale(sale.saleId!, "cancelled", {
    manual: true,
    reason: "Fixture cancellation",
  });
  assert.equal(
    findFragrances((await fake.get<Product[]>("amoruh:products"))!, "vanilla")
      .results.length,
    1,
    "reservation release restores recommendations",
  );
  console.log(
    "Fragrance Finder: notes/multiple constraints, gender/unisex, aliases, seasons/occasion, negatives, price caveat, local similarity/ambiguity, sold-out/archived stock, all note-field fallbacks, deterministic bounded ranking, read-only search, real fully-reserved/released inventory and existing Load Now staging #27 without sale/advance passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
