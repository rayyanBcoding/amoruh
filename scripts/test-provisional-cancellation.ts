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
  const { KEYS } = await import("../src/lib/intake-db");
  const { REAL_ACTIVE_KEY } = await import("../src/lib/live-mode-guard");
  const { cancelProvisionalSale } =
    await import("../src/lib/provisional-cancellation");
  const { correctProvisionalPrice } =
    await import("../src/lib/provisional-price-correction");
  const { POST } = await import("../src/app/api/live/provisional-cancel/route");
  const { NextRequest } = await import("next/server");
  process.env.SITE_PASSCODE = "test-only";
  process.env.AUTH_COOKIE_SECRET = "cancellation-test";
  const { computeAuthToken } = await import("../src/lib/auth");
  const cookie = "amoruh_auth=" + (await computeAuthToken());
  async function fixture(
    qty = 2,
    stock = 4,
    lotMode: "split" | "none" = "split",
  ) {
    fake.strings.clear();
    fake.zsets.clear();
    fake.lists.clear();
    await fake.set("amoruh:products", [
      { ...seed[0], id: "p1", sku: "p1", inventory: stock, cost: 25 },
      { ...seed[0], id: "other", inventory: 7 },
    ]);
    if (lotMode === "split") {
      await fake.set(KEYS.pos, [
        { id: "po", shippingCost: 0, totalExpectedQty: stock },
      ]);
      await fake.set(KEYS.lots("p1"), [
        {
          id: "l1",
          productId: "p1",
          poId: "po",
          poLineId: "line1",
          receivedQuantity: Math.min(1, stock),
          unitCost: 10,
          receivedDate: "2026-12-01",
        },
        {
          id: "l2",
          productId: "p1",
          poId: "po",
          poLineId: "line2",
          receivedQuantity: Math.max(0, stock - 1),
          unitCost: 20,
          receivedDate: "2026-12-02",
        },
      ]);
      await fake.set(KEYS.inventoryTransactions, [
        {
          id: "r1",
          productId: "p1",
          lotId: "l1",
          poId: "po",
          quantityDelta: Math.min(1, stock),
          reason: "po_receiving",
        },
        {
          id: "r2",
          productId: "p1",
          lotId: "l2",
          poId: "po",
          quantityDelta: Math.max(0, stock - 1),
          reason: "po_receiving",
        },
      ]);
    }
    const session = await live.startLiveSession(
      "Cancellation fixture",
      "Host",
      "provisional",
    );
    await fake.set(core.PL.sequence(session.id), 169);
    await live.patchSessionState(session.id, { currentProductId: "p1" });
    const record = await live.goLiveRecordSale({
      sessionId: session.id,
      productId: "p1",
      quantity: qty,
      winningBid: 60,
      operator: "Host",
      idempotencyKey: "fixture-record-170",
      expectedAuctionNumber: 170,
      allowOversell: qty > stock,
    });
    const sale = (await fake.get<SaleRecord>(sales.saleKeyOf(record.saleId!)))!;
    const input = {
      sessionId: session.id,
      saleId: sale.id,
      expectedVersion: 0,
      operator: "Host",
      reason: "Failed TikTok payment",
      stockRestorationConfirmed: true,
      idempotencyKey: "cancel-fixture-170",
    };
    return { session, sale, input };
  }
  const request = (
    body: unknown,
    auth = true,
    origin = "https://amoruh.test",
  ) =>
    new NextRequest("https://amoruh.test/api/live/provisional-cancel", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        ...(auth ? { cookie } : {}),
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
  assert.equal(sale.landedCostAtSale, 15);
  assert.equal(
    (await live.getOrderDetail(sale.id))!.provisionalCancelEditable,
    true,
  );
  assert.equal((await live.getOrderDetail(sale.id))!.editable, false);
  for (const [body, status] of [
    [{ ...input, reason: "" }, 400],
    [{ ...input, operator: "" }, 400],
    [{ ...input, stockRestorationConfirmed: false }, 400],
    [{ ...input, expectedVersion: undefined }, 400],
    [{ ...input, expectedVersion: 1 }, 409],
    [{ ...input, sessionId: "wrong-session" }, 409],
    [{ ...input, newPrice: 30 }, 400],
    [{ ...input, newQuantity: 1 }, 400],
    [{ ...input, idempotencyKey: 5 }, 400],
  ] as const) {
    const before = snapshot();
    const r = await POST(request(body));
    assert.equal(r.status, status, await r.text());
    assert.equal(snapshot(), before);
  }
  let before = snapshot();
  assert.equal((await POST(request(input, false))).status, 401);
  assert.equal(
    (await POST(request(input, true, "https://foreign.test"))).status,
    403,
  );
  assert.equal(snapshot(), before);
  const lotsBefore = await fake.get(KEYS.lots("p1")),
    posBefore = await fake.get(KEYS.pos),
    sequenceBefore = await core.currentAuctionNumber(session.id),
    bindingBefore = await fake.get(core.PL.binding(session.id));
  const originalProducts = (await fake.get<Product[]>("amoruh:products"))!;
  const oldStrings = new Map(fake.strings);
  fake.written.clear();
  const r = await POST(request(input));
  assert.equal(r.status, 200, await r.clone().text());
  const cancelled = (await r.json()).sale as SaleRecord;
  assert.equal(cancelled.status, "canceled");
  assert.equal(cancelled.provisional!.state, "released");
  assert.equal(cancelled.price, sale.price);
  assert.equal(cancelled.quantity, sale.quantity);
  assert.equal(cancelled.landedCostAtSale, 15);
  assert.deepEqual(
    cancelled.provisional!.allocations,
    sale.provisional!.allocations,
  );
  assert.equal(cancelled.liveOrderNumber, 170);
  assert.deepEqual(await core.inventoryAvailability("p1"), {
    available: 4,
    reserved: 0,
    onHand: 4,
  });
  assert.deepEqual(
    (await fake.get<Product[]>("amoruh:products"))![1],
    originalProducts[1],
  );
  assert.deepEqual(await fake.get(KEYS.lots("p1")), lotsBefore);
  assert.deepEqual(await fake.get(KEYS.pos), posBefore);
  assert.equal(await core.currentAuctionNumber(session.id), sequenceBefore);
  assert.deepEqual(await fake.get(core.PL.binding(session.id)), bindingBefore);
  const allowed = new Set([
    sales.saleKeyOf(sale.id),
    sales.saleAuditKey(sale.id),
    "amoruh:products",
    "amoruh:product_version:p1",
    KEYS.inventoryTransactions,
    "amoruh:live:reserved_sales",
    "amoruh:version",
    "amoruh:live:provisional_cancel_idem:" + input.idempotencyKey,
  ]);
  for (const key of fake.written)
    assert.ok(allowed.has(key), "unexpected write " + key);
  for (const [k, v] of oldStrings)
    if (!allowed.has(k)) assert.equal(fake.strings.get(k), v, k);
  const tx = (await fake.get<Record<string, unknown>[]>(
    KEYS.inventoryTransactions,
  ))!;
  const release = tx.filter(
    (t) => t.saleId === sale.id && t.reason === "reservation_release",
  );
  assert.equal(release.length, 2);
  assert.equal(
    release.reduce((n, t) => n + Number(t.quantityDelta), 0),
    2,
  );
  const audit = (await sales.getSaleAudit(sale.id)).at(-1)!;
  assert.equal(audit.reason, input.reason);
  assert.equal(audit.before!.status, "provisional");
  assert.equal(audit.after!.status, "canceled");
  const stats = await live.getSessionStats(session.id);
  assert.equal(stats.provisionalRevenue, 0);
  assert.equal(stats.provisionalCostOfGoods, 0);
  assert.equal(stats.provisionalGrossProfit, null);
  assert.equal(stats.canceledOrders, 1);
  assert.equal(
    (await live.getOrderDetail(sale.id))!.provisionalCancelEditable,
    false,
  );
  assert.equal(
    (await live.getSessionOrderLedger(session.id)).rows[0].status,
    "canceled",
  );
  before = snapshot();
  assert.equal((await POST(request(input))).status, 200);
  assert.equal(snapshot(), before, "lost-response replay writes nothing");
  assert.equal(
    (await POST(request({ ...input, reason: "Other reason" }))).status,
    409,
  );
  assert.equal(
    (
      await POST(
        request({ ...input, idempotencyKey: "another-cancellation-key" }),
      )
    ).status,
    409,
  );
  assert.equal((await core.inventoryAvailability("p1")).available, 4);
  assert.equal(
    (
      await core.settleSale(sale.id, "cancelled", {
        manual: true,
        reason: "Repeated source event",
      })
    ).changed,
    false,
  );
  const paidLater = await core.settleSale(sale.id, "paid", {
    manual: true,
    reason: "Payment after cancellation",
  });
  assert.equal(paidLater.changed, false);
  assert.ok(paidLater.review);
  assert.equal((await core.inventoryAvailability("p1")).available, 4);
  // Ended session still works, without affecting a newer LIVE or its sequence.
  ({ session, sale, input } = await fixture());
  await live.endLiveSession(session.id);
  const later = await live.startLiveSession("Next LIVE", "Host", "provisional");
  await cancelProvisionalSale(input);
  assert.equal(await fake.get(REAL_ACTIVE_KEY), later.id);
  assert.equal(await core.currentAuctionNumber(later.id), 1);
  assert.equal((await live.getSessionStats(session.id)).provisionalRevenue, 0);
  for (const [qty, stock, lotMode] of [
    [6, 4, "split"],
    [3, 0, "split"],
    [2, 4, "none"],
  ] as const) {
    ({ session, sale, input } = await fixture(qty, stock, lotMode));
    await cancelProvisionalSale(input);
    assert.deepEqual(await core.inventoryAvailability("p1"), {
      available: stock,
      reserved: 0,
      onHand: stock,
    });
    assert.equal((await sales.getSaleRecordById(sale.id))!.quantity, qty);
    before = snapshot();
    await cancelProvisionalSale(input);
    assert.equal(
      snapshot(),
      before,
      "oversold/no-lot replay never invents stock",
    );
  }
  // Price correction and cancellation use the same sale version, preserving corrected amount.
  ({ session, sale, input } = await fixture());
  await correctProvisionalPrice({
    ...input,
    newPrice: 30,
    idempotencyKey: "correct-before-cancel",
  });
  await cancelProvisionalSale({ ...input, expectedVersion: 1 });
  assert.equal((await sales.getSaleRecordById(sale.id))!.price, 30);
  ({ session, sale, input } = await fixture());
  const competing = await Promise.allSettled([
    cancelProvisionalSale(input),
    cancelProvisionalSale({
      ...input,
      idempotencyKey: "second-cancel-request",
    }),
  ]);
  assert.equal(competing.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await core.inventoryAvailability("p1")).available, 4);
  const evaluate = fake.eval.bind(fake);
  for (const race of ["paid", "price", "stock", "ended"] as const) {
    ({ session, sale, input } = await fixture());
    let injected = false;
    fake.eval = async (script, keys, args) => {
      if (
        !injected &&
        keys[0].startsWith("amoruh:live:provisional_cancel_idem:")
      ) {
        injected = true;
        fake.eval = evaluate;
        if (race === "paid")
          await core.settleSale(sale.id, "paid", {
            manual: true,
            reason: "Concurrent paid",
          });
        else if (race === "price")
          await correctProvisionalPrice({
            ...input,
            newPrice: 30,
            idempotencyKey: "racing-price-correction",
          });
        else if (race === "ended")
          await fake.set(core.PL.session(session.id), {
            ...session,
            status: "ended",
          });
        else
          await fake.set(
            "amoruh:products",
            (await fake.get<Product[]>("amoruh:products"))!.map((p) =>
              p.id === "other" ? { ...p, inventory: 9 } : p,
            ),
          );
      }
      return evaluate(script, keys, args);
    };
    await assert.rejects(
      cancelProvisionalSale(input),
      /changed during cancellation/,
    );
    fake.eval = evaluate;
    assert.equal(
      (await core.inventoryAvailability("p1")).available,
      2,
      "racing request cannot release stock",
    );
    if (race === "stock")
      assert.equal(
        (await fake.get<Product[]>("amoruh:products"))![1].inventory,
        9,
      );
  }
  for (const malformed of [
    "audit",
    "counter",
    "missing-index",
    "fifo",
    "paid",
    "refunded",
    "returned",
  ] as const) {
    ({ session, sale, input } = await fixture());
    if (malformed === "audit") {
      fake.lists.delete(sales.saleAuditKey(sale.id));
      await fake.set(sales.saleAuditKey(sale.id), "bad type");
    } else if (malformed === "counter")
      await fake.set("amoruh:version", "bad-counter");
    else if (malformed === "missing-index")
      await fake.zrem("amoruh:live:reserved_sales", sale.id);
    else if (malformed === "fifo")
      await fake.set(sales.saleKeyOf(sale.id), {
        ...sale,
        provisional: {
          ...sale.provisional,
          allocations: [{ ...sale.provisional!.allocations[0], quantity: 3 }],
        },
      });
    else
      await core.settleSale(sale.id, malformed, {
        manual: true,
        reason: "Settled fixture",
      });
    before = snapshot();
    const result = await POST(request(input));
    assert.equal(result.status, 409, malformed + " " + (await result.text()));
    assert.equal(
      snapshot(),
      before,
      "invalid/terminal cancellation must be mutation-free",
    );
  }
  ({ session, sale, input } = await fixture());
  await assert.rejects(
    sales.cancelSale({
      saleId: sale.id,
      operator: "Host",
      idempotencyKey: "legacy-cancel-refused",
    }),
    /reconciliation/,
  );
  console.log(
    "Provisional cancellation: active/ended History, exact once FIFO reservation release, revenue/profit removal, audit/retained record, known/unknown/oversold/no-lot stock, price/version/concurrency/payment/receiving races, malformed/settled refusal, auth/CSRF, no automatic re-commit and legacy guards passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
