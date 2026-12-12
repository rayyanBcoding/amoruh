import assert from "node:assert/strict";
import { installFakeRedis } from "./support/fake-redis";
import seed from "../data/products.json";
import type { Product } from "../src/lib/types";
import type { SaleRecord } from "../src/lib/sales-analytics";
const fake = installFakeRedis();
async function main() {
  const live = await import("../src/lib/live-db"),
    core = await import("../src/lib/provisional-live"),
    sales = await import("../src/lib/sales-analytics");
  const { REAL_ACTIVE_KEY } = await import("../src/lib/live-mode-guard");
  const { KEYS } = await import("../src/lib/intake-db");
  const { correctProvisionalPrice, canCorrectProvisionalPrice } =
    await import("../src/lib/provisional-price-correction");
  const { POST } = await import("../src/app/api/live/provisional-price/route");
  const { NextRequest } = await import("next/server");
  process.env.SITE_PASSCODE = "test-only";
  process.env.AUTH_COOKIE_SECRET = "provisional-price-fixture";
  const { computeAuthToken } = await import("../src/lib/auth");
  const cookie = "amoruh_auth=" + (await computeAuthToken());
  const fixture = async () => {
    fake.strings.clear();
    fake.lists.clear();
    fake.zsets.clear();
    await fake.set("amoruh:products", [
      { ...seed[0], id: "p1", sku: "p1", inventory: 4, cost: 999 },
    ] as Product[]);
    await fake.set(KEYS.pos, [
      { id: "po1", shippingCost: 0, totalExpectedQty: 4 },
    ]);
    await fake.set(KEYS.lots("p1"), [
      {
        id: "l1",
        productId: "p1",
        poId: "po1",
        poLineId: "line1",
        receivedQuantity: 4,
        unitCost: 10,
        receivedDate: "2026-12-01",
      },
    ]);
    await fake.set(KEYS.inventoryTransactions, [
      {
        id: "receive1",
        productId: "p1",
        lotId: "l1",
        poId: "po1",
        quantityDelta: 4,
        reason: "po_receiving",
      },
    ]);
    const session = await live.startLiveSession(
      "Active LIVE price fixture",
      "Operator",
      "provisional",
    );
    await fake.set(core.PL.sequence(session.id), 169);
    await live.patchSessionState(session.id, { currentProductId: "p1" });
    const result = await live.goLiveRecordSale({
      sessionId: session.id,
      productId: "p1",
      quantity: 1,
      winningBid: 170123456789,
      operator: "Operator",
      idempotencyKey: "fixture-sale-170",
      expectedAuctionNumber: 170,
    });
    const sale = (await fake.get<SaleRecord>(sales.saleKeyOf(result.saleId!)))!;
    const input = {
      sessionId: session.id,
      saleId: sale.id,
      newPrice: 27,
      expectedVersion: sale.saleVersion,
      operator: "Operator",
      reason: "Mistyped winning price for #170",
      idempotencyKey: "price-correct-170",
    };
    return { session, sale, input };
  };
  const req = (
    body: unknown,
    authenticated = true,
    origin = "https://amoruh.test",
  ) =>
    new NextRequest("https://amoruh.test/api/live/provisional-price", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        ...(authenticated ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const snapshot = () =>
    JSON.stringify({
      strings: [...fake.strings],
      lists: [...fake.lists],
      zsets: [...fake.zsets].map(([k, v]) => [k, [...v]]),
    });
  let { session, sale, input } = await fixture();
  assert.equal(sale.liveOrderNumber, 170);
  assert.equal(sale.landedCostAtSale, 10);
  assert.equal((await live.getOrderDetail(sale.id))!.editable, false);
  assert.equal(
    (await live.getOrderDetail(sale.id))!.provisionalPriceEditable,
    true,
  );
  for (const [body, status] of [
    [{ ...input, newPrice: -1 }, 400],
    [{ ...input, newPrice: 27.001 }, 400],
    [{ ...input, newPrice: 1e18 }, 400],
    [{ ...input, newPrice: "27" }, 400],
    [{ ...input, reason: "" }, 400],
    [{ ...input, operator: "" }, 400],
    [{ ...input, expectedVersion: undefined }, 400],
    [{ ...input, expectedVersion: 99 }, 409],
    [{ ...input, idempotencyKey: 1 }, 400],
    [{ ...input, newQuantity: 2 }, 400],
    [{ ...input, newProductId: "p2" }, 400],
  ] as const) {
    const before = snapshot();
    const r = await POST(req(body));
    assert.equal(
      r.status,
      status,
      JSON.stringify(body) + " " + (await r.text()),
    );
    assert.equal(snapshot(), before);
  }
  let before = snapshot();
  assert.equal((await POST(req(input, false))).status, 401);
  assert.equal(
    (await POST(req(input, true, "https://foreign.test"))).status,
    403,
  );
  assert.equal(snapshot(), before);
  const baselineStrings = new Map(fake.strings),
    baselineLists = new Map([...fake.lists].map(([k, v]) => [k, [...v]])),
    baselineZsets = JSON.stringify(
      [...fake.zsets].map(([k, v]) => [k, [...v]]),
    );
  fake.written.clear();
  const response = await POST(req(input));
  assert.equal(response.status, 200, await response.clone().text());
  const corrected = (await response.json()).sale as SaleRecord;
  assert.equal(corrected.price, 27);
  assert.equal(corrected.originalPrice, 170123456789);
  assert.equal(corrected.saleVersion, 1);
  const strip = (s: SaleRecord) => {
    const {
      price: _p,
      originalPrice: _o,
      saleVersion: _v,
      correctedAt: _a,
      correctedBy: _b,
      ...rest
    } = s;
    void _p;
    void _o;
    void _v;
    void _a;
    void _b;
    return rest;
  };
  assert.deepEqual(
    strip(corrected),
    strip(sale),
    "only price/correction metadata changes",
  );
  assert.deepEqual(corrected.provisional, sale.provisional);
  assert.equal(corrected.landedCostAtSale, 10);
  assert.equal(corrected.liveOrderNumber, 170);
  const allowed = new Set([
    sales.saleKeyOf(sale.id),
    sales.saleAuditKey(sale.id),
    "amoruh:version",
    "amoruh:live:provisional_price_idem:" + input.idempotencyKey,
  ]);
  for (const key of fake.written)
    assert.ok(allowed.has(key), "unexpected write " + key);
  for (const [key, value] of baselineStrings)
    if (!allowed.has(key)) assert.equal(fake.strings.get(key), value, key);
  for (const [key, value] of baselineLists)
    if (!allowed.has(key)) assert.deepEqual(fake.lists.get(key), value, key);
  assert.equal(
    JSON.stringify([...fake.zsets].map(([k, v]) => [k, [...v]])),
    baselineZsets,
    "reservation, presentation and sale indexes unchanged",
  );
  assert.deepEqual(await core.inventoryAvailability("p1"), {
    available: 3,
    reserved: 1,
    onHand: 4,
  });
  assert.equal(await core.currentAuctionNumber(session.id), 171);
  const audit = await sales.getSaleAudit(sale.id);
  const last = audit.at(-1)!;
  assert.equal(last.action, "price_changed");
  assert.equal(last.reason, input.reason);
  assert.equal(last.before!.price, sale.price);
  assert.equal(last.after!.price, 27);
  const stats = await live.getSessionStats(session.id);
  assert.equal(stats.provisionalRevenue, 27);
  assert.equal(stats.provisionalCostOfGoods, 10);
  assert.equal(stats.provisionalGrossProfit, 17);
  assert.equal(stats.revenue, 0, "not confirmed");
  const ledger = await live.getSessionOrderLedger(session.id);
  assert.equal(ledger.rows[0].financials.profit, 17);
  before = snapshot();
  assert.equal((await POST(req(input))).status, 200);
  assert.equal(snapshot(), before, "replay adds no audit/counter/stock change");
  assert.equal(
    (await POST(req({ ...input, newPrice: 28 }))).status,
    409,
    "request key cannot be reused for another amount",
  );
  assert.equal(
    (await POST(req({ ...input, idempotencyKey: "different-request" }))).status,
    409,
    "stale version fails",
  );
  await assert.rejects(
    sales.editSale({
      saleId: sale.id,
      newPrice: 28,
      operator: "Operator",
      idempotencyKey: "legacy-still-blocked",
    }),
    /reconciliation/,
  );
  // A later correction preserves the FIRST original and the same FIFO commitment.
  await correctProvisionalPrice({
    ...input,
    newPrice: 28,
    expectedVersion: 1,
    idempotencyKey: "price-correct-again",
  });
  assert.equal(
    (await sales.getSaleRecordById(sale.id))!.originalPrice,
    sale.price,
  );
  // Subsequent TikTok PAID finalizes the corrected amount without another decrement.
  await core.settleSale(sale.id, "paid", {
    manual: true,
    reason: "Paid fixture",
  });
  assert.equal((await live.getSessionStats(session.id)).revenue, 28);
  assert.equal((await core.inventoryAvailability("p1")).available, 3);
  assert.equal(
    (await live.getOrderDetail(sale.id))!.provisionalPriceEditable,
    false,
  );
  assert.equal(
    (
      await POST(
        req({
          ...input,
          expectedVersion: 3,
          idempotencyKey: "after-paid-price",
        }),
      )
    ).status,
    409,
  );
  // Unknown frozen costs stay unknown, never invented as zero.
  ({ session, sale, input } = await fixture());
  await fake.set(sales.saleKeyOf(sale.id), { ...sale, landedCostAtSale: null });
  await correctProvisionalPrice(input);
  const missing = await live.getSessionStats(session.id);
  assert.equal(missing.provisionalRevenue, 27);
  assert.equal(missing.provisionalGrossProfit, null);
  assert.equal(missing.provisionalOrdersMissingCost, 1);
  // Competing operators cannot overwrite one another with the same expected version.
  ({ session, sale, input } = await fixture());
  const competing = await Promise.allSettled([
    correctProvisionalPrice(input),
    correctProvisionalPrice({
      ...input,
      newPrice: 28,
      idempotencyKey: "second-operator-price",
    }),
  ]);
  assert.equal(competing.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await sales.getSaleRecordById(sale.id))!.saleVersion, 1);
  // Concurrent settlement, session end, or active-pointer change wins its CAS;
  // the correction must reject without reverting that other action.
  const evaluate = fake.eval.bind(fake);
  for (const race of ["paid", "ended", "pointer"] as const) {
    ({ session, sale, input } = await fixture());
    let injected = false;
    fake.eval = async (script, keys, args) => {
      if (
        !injected &&
        keys[0].startsWith("amoruh:live:provisional_price_idem:")
      ) {
        injected = true;
        fake.eval = evaluate;
        if (race === "paid")
          await core.settleSale(sale.id, "paid", {
            manual: true,
            reason: "Concurrent payment",
          });
        else if (race === "ended")
          await fake.set(core.PL.session(session.id), {
            ...session,
            status: "ended",
          });
        else await fake.set(REAL_ACTIVE_KEY, "another-session");
      }
      return evaluate(script, keys, args);
    };
    await assert.rejects(
      correctProvisionalPrice(input),
      /changed during correction/,
    );
    fake.eval = evaluate;
    assert.equal((await sales.getSaleRecordById(sale.id))!.price, sale.price);
  }
  // Corrupted audit/counter types are rejected BEFORE the sale SET.
  for (const corrupt of ["audit", "counter"] as const) {
    ({ session, sale, input } = await fixture());
    if (corrupt === "audit") {
      fake.lists.delete(sales.saleAuditKey(sale.id));
      await fake.set(sales.saleAuditKey(sale.id), "wrong type");
    } else await fake.set("amoruh:version", "not-an-integer");
    before = snapshot();
    await assert.rejects(
      correctProvisionalPrice(input),
      /storage needs review/,
    );
    assert.equal(snapshot(), before);
  }
  // Closed/settled/recovered/manual records never gain a generic edit capability.
  ({ session, sale, input } = await fixture());
  for (const status of [
    "completed",
    "canceled",
    "refunded",
    "returned",
  ] as const)
    assert.equal(
      canCorrectProvisionalPrice(session, { ...sale, status }),
      false,
    );
  assert.equal(
    canCorrectProvisionalPrice({ ...session, status: "ended" }, sale),
    true,
  );
  assert.equal(
    canCorrectProvisionalPrice({ ...session, saleWorkflow: "manual" }, sale),
    false,
  );
  assert.equal(
    canCorrectProvisionalPrice(session, { ...sale, liveSessionId: "other" }),
    false,
  );
  await live.endLiveSession(session.id);
  assert.equal((await live.getOrderDetail(sale.id))!.editable, false);
  assert.equal(
    (await live.getOrderDetail(sale.id))!.provisionalPriceEditable,
    true,
  );
  const later = await live.startLiveSession(
    "A different LIVE",
    "Operator",
    "provisional",
  );
  assert.equal(
    (await POST(req(input))).status,
    200,
    "ended unreconciled order can be corrected even if another LIVE started",
  );
  assert.equal(
    (await live.getSessionStats(session.id)).provisionalGrossProfit,
    17,
  );
  assert.equal(await fake.get(REAL_ACTIVE_KEY), later.id);
  assert.equal(await core.currentAuctionNumber(later.id), 1);
  assert.equal(
    (await live.getOrderDetail(sale.id))!.editable,
    false,
    "ended session stays locked for generic edits",
  );
  console.log(
    "Provisional price correction (active + ended): #170 long entry→$27, revenue/profit $27/$17, frozen FIFO/cost/stock/number untouched, actual-Lua narrow writes, audit/original, safe replay/version/concurrency, payment/end/pointer races, malformed storage, unknown cost, auth/CSRF and unchanged generic guards passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
