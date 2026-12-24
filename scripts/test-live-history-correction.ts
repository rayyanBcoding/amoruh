import assert from "node:assert/strict";
import { installFakeRedis } from "./support/fake-redis";
import seed from "../data/products.json";
import type { Product } from "../src/lib/types";
import type { SaleRecord } from "../src/lib/sales-analytics";
const fake = installFakeRedis();
async function main() {
  const live = await import("../src/lib/live-db");
  const { PL, settleSale, inventoryAvailability } =
    await import("../src/lib/provisional-live");
  const sales = await import("../src/lib/sales-analytics");
  const { KEYS } = await import("../src/lib/intake-db");
  const { correctHistorySale, canCorrectHistorySale } =
    await import("../src/lib/live-history-correction");
  const fixture = async (
    workflow: "manual" | "provisional" = "provisional",
    ended = true,
  ) => {
    fake.strings.clear();
    fake.lists.clear();
    fake.zsets.clear();
    await fake.set(
      "amoruh:products",
      [1, 2].map((i) => ({
        ...seed[0],
        id: `p${i}`,
        sku: `sku${i}`,
        status: "draft",
        inventory: 4,
        cost: 999,
      })) as Product[],
    );
    await fake.set(KEYS.pos, [
      { id: "po", shippingCost: 0, totalExpectedQty: 8 },
    ]);
    for (const i of [1, 2])
      await fake.set(KEYS.lots(`p${i}`), [
        {
          id: `l${i}`,
          productId: `p${i}`,
          poId: "po",
          poLineId: `line${i}`,
          receivedQuantity: 4,
          unitCost: i * 10,
          receivedDate: "2026-12-01",
        },
      ]);
    await fake.set(
      KEYS.inventoryTransactions,
      [1, 2].map((i) => ({
        id: `receive${i}`,
        productId: `p${i}`,
        lotId: `l${i}`,
        poId: "po",
        poLineId: `line${i}`,
        quantityDelta: 4,
        reason: "po_receiving",
      })),
    );
    const session = await live.startLiveSession(
      "12/22 LIVE correction fixture",
      "Operator",
      workflow,
    );
    await fake.set(PL.sequence(session.id), 169);
    await live.patchSessionState(session.id, { currentProductId: "p1" });
    const recorded = await live.goLiveRecordSale({
      sessionId: session.id,
      productId: "p1",
      quantity: 2,
      winningBid: 308011003993802,
      operator: "Operator",
      expectedAuctionNumber: 170,
      idempotencyKey: "fixture-sale-170",
    });
    if (ended) await live.endLiveSession(session.id);
    const sale = (await fake.get<SaleRecord>(
      sales.saleKeyOf(recorded.saleId!),
    ))!;
    return {
      session,
      sale,
      input: {
        sessionId: session.id,
        saleId: sale.id,
        expectedVersion: sale.saleVersion,
        newPrice: 30,
        operator: "Operator",
        reason: "Wrong item and price",
        idempotencyKey: "correct-history-170",
      },
    };
  };
  const snapshot = () =>
    JSON.stringify([
      [...fake.strings],
      [...fake.zsets].map(([k, v]) => [k, [...v]]),
      [...fake.lists],
    ]);
  for (const workflow of ["manual", "provisional"] as const)
    for (const ended of [true, false]) {
      const { session, sale, input } = await fixture(workflow, ended);
      assert.equal(
        (await live.getOrderDetail(sale.id))!.historyEditEligible,
        true,
      );
      const stock = await fake.get("amoruh:products"),
        ledger = await fake.get(KEYS.inventoryTransactions);
      await correctHistorySale(input);
      assert.deepEqual(await fake.get("amoruh:products"), stock);
      assert.deepEqual(await fake.get(KEYS.inventoryTransactions), ledger);
      let updated = (await sales.getSaleRecordById(sale.id))!;
      assert.equal(updated.price, 30);
      assert.equal(updated.landedCostAtSale, 10);
      assert.equal(updated.liveOrderNumber, 170);
      assert.equal(updated.status, sale.status);
      let stats = await live.getSessionStats(session.id);
      assert.equal(
        workflow === "provisional" ? stats.provisionalRevenue : stats.revenue,
        30,
      );
      assert.equal(
        workflow === "provisional"
          ? stats.provisionalGrossProfit
          : stats.estimatedGrossProfit,
        10,
      );
      const after = snapshot();
      await correctHistorySale(input);
      assert.equal(snapshot(), after);
      await assert.rejects(
        correctHistorySale({ ...input, newPrice: 31 }),
        /key was already used/,
      );
      await assert.rejects(
        correctHistorySale({ ...input, idempotencyKey: "stale-version" }),
        /Sale changed/,
      );
      const swap = {
        ...input,
        expectedVersion: updated.saleVersion,
        newProductId: "p2",
        idempotencyKey: "swap-history-170",
        stockCorrectionConfirmed: true,
      };
      const before = snapshot();
      await assert.rejects(
        correctHistorySale({ ...swap, stockCorrectionConfirmed: false }),
        /Explicit confirmation/,
      );
      assert.equal(snapshot(), before);
      await correctHistorySale(swap);
      updated = (await sales.getSaleRecordById(sale.id))!;
      assert.equal(updated.productId, "p2");
      assert.equal(updated.landedCostAtSale, 20);
      assert.equal(updated.price, 30);
      assert.equal(updated.quantity, 2);
      assert.equal(updated.liveOrderNumber, 170);
      assert.equal(updated.provisional!.state, sale.provisional!.state);
      assert.equal(updated.provisional!.source, sale.provisional!.source);
      assert.equal((await inventoryAvailability("p1")).available, 4);
      assert.equal((await inventoryAvailability("p2")).available, 2);
      assert.equal(
        (await fake.get<{ productId: string }>(
          sales.presentationKey(sale.presentationId!),
        ))!.productId,
        "p2",
      );
      assert.equal(
        await fake.zscore("amoruh:sales:by_product:p1", sale.id),
        null,
      );
      assert.notEqual(
        await fake.zscore("amoruh:sales:by_product:p2", sale.id),
        null,
      );
      stats = await live.getSessionStats(session.id);
      assert.equal(
        workflow === "provisional"
          ? stats.provisionalGrossProfit
          : stats.estimatedGrossProfit,
        -10,
      );
      const swapped = snapshot();
      await correctHistorySale(swap);
      assert.equal(snapshot(), swapped);
      if (workflow === "provisional") {
        await settleSale(sale.id, "paid", {
          manual: true,
          reason: "Confirm corrected sale",
        });
        assert.equal(
          (await inventoryAvailability("p2")).available,
          2,
          "paid does not deduct twice",
        );
        assert.equal((await live.getSessionStats(session.id)).revenue, 30);
        updated = (await sales.getSaleRecordById(sale.id))!;
        await correctHistorySale({
          ...swap,
          newProductId: "p1",
          expectedVersion: updated.saleVersion,
          idempotencyKey: "paid-product-back",
        });
        assert.equal((await inventoryAvailability("p1")).available, 2);
        assert.equal((await inventoryAvailability("p2")).available, 4);
      }
    }
  // Cancellation after a correction releases the replacement, not the old item.
  const cancellationFixture = await fixture();
  await correctHistorySale({
    ...cancellationFixture.input,
    newProductId: "p2",
    stockCorrectionConfirmed: true,
  });
  const corrected = (await sales.getSaleRecordById(
    cancellationFixture.sale.id,
  ))!;
  const { cancelProvisionalSale } =
    await import("../src/lib/provisional-cancellation");
  const cancellation = {
    ...cancellationFixture.input,
    expectedVersion: corrected.saleVersion,
    stockRestorationConfirmed: true,
    idempotencyKey: "cancel-corrected-sale",
  };
  const cleanCorrectedLedger = await fake.get<Record<string,unknown>[]>(KEYS.inventoryTransactions);
  await fake.set(KEYS.inventoryTransactions,[...cleanCorrectedLedger!,{saleId:corrected.id,productId:"foreign",lotId:"l2",quantityDelta:-1}]);
  const invalidLedgerSnapshot=snapshot();
  await assert.rejects(cancelProvisionalSale(cancellation),/unrecognized held quantity/);
  assert.equal(snapshot(),invalidLedgerSnapshot,"foreign held units cannot be silently ignored");
  await fake.set(KEYS.inventoryTransactions,cleanCorrectedLedger);
  await cancelProvisionalSale(cancellation);
  await cancelProvisionalSale(cancellation);
  assert.equal((await inventoryAvailability("p1")).available, 4);
  assert.equal((await inventoryAvailability("p2")).available, 4);
  assert.equal(
    (await live.getSessionStats(cancellationFixture.session.id))
      .provisionalRevenue,
    0,
  );
  // An oversold original restores only its actual commitment; replacement gets full FIFO consumption.
  const oversoldFixture = await fixture();
  await fake.set(sales.saleKeyOf(oversoldFixture.sale.id), {
    ...oversoldFixture.sale,
    oversoldQuantity: 1,
    provisional: {
      ...oversoldFixture.sale.provisional!,
      committedQuantity: 1,
      allocations: [
        { ...oversoldFixture.sale.provisional!.allocations[0], quantity: 1 },
      ],
    },
  });
  const oversoldTransactions = await fake.get<
    { saleId?: string; quantityDelta: number }[]
  >(KEYS.inventoryTransactions);
  await fake.set(
    KEYS.inventoryTransactions,
    oversoldTransactions!.map((t) =>
      t.saleId === oversoldFixture.sale.id ? { ...t, quantityDelta: -1 } : t,
    ),
  );
  await correctHistorySale({
    ...oversoldFixture.input,
    newProductId: "p2",
    stockCorrectionConfirmed: true,
  });
  assert.equal(
    (await inventoryAvailability("p1")).available,
    3,
    "only one actually committed unit restored",
  );
  assert.equal((await inventoryAvailability("p2")).available, 2);
  // Replacement with no FIFO history and no known cost keeps profit unknown.
  const unknownFixture = await fixture();
  await fake.del(KEYS.lots("p2"));
  const unknownProducts = await fake.get<Product[]>("amoruh:products");
  await fake.set(
    "amoruh:products",
    unknownProducts!.map((p) => (p.id === "p2" ? { ...p, cost: 0 } : p)),
  );
  await correctHistorySale({
    ...unknownFixture.input,
    newProductId: "p2",
    stockCorrectionConfirmed: true,
  });
  assert.equal(
    (await sales.getSaleRecordById(unknownFixture.sale.id))!.landedCostAtSale,
    null,
  );
  assert.equal(
    (await live.getSessionStats(unknownFixture.session.id))
      .provisionalGrossProfit,
    null,
  );

  // Legacy ended sessions retain their original representation and FIFO/cancel path.
  let f = await fixture("manual");
  const legacy = { ...f.sale, provisional: undefined };
  await fake.set(sales.saleKeyOf(f.sale.id), legacy);
  await correctHistorySale({
    ...f.input,
    newProductId: "p2",
    stockCorrectionConfirmed: true,
  });
  assert.equal(
    (await sales.getSaleRecordById(f.sale.id))!.provisional,
    undefined,
  );
  assert.equal((await inventoryAvailability("p1")).available, 4);
  assert.equal((await inventoryAvailability("p2")).available, 2);
  // Atomic race, corrupt index/audit, insufficient stock, foreign/terminal sales.
  f = await fixture();
  const move = {
    ...f.input,
    newProductId: "p2",
    stockCorrectionConfirmed: true,
  };
  for (const key of [
    sales.saleAuditKey(f.sale.id),
    "amoruh:sales:by_product:p2",
    "amoruh:version",
  ]) {
    const previous = await fake.get(key);
    await fake.set(key, "corrupt");
    const before = snapshot();
    await assert.rejects(correctHistorySale(move), /storage type/);
    assert.equal(snapshot(), before);
    await fake.del(key);
    if (previous !== null) await fake.set(key, previous);
  }
  const originalProducts = await fake.get<Product[]>("amoruh:products");
  await fake.set(
    "amoruh:products",
    originalProducts!.map((p) => (p.id === "p2" ? { ...p, inventory: 0 } : p)),
  );
  let before = snapshot();
  await assert.rejects(correctHistorySale(move), /Not enough/);
  assert.equal(snapshot(), before);
  await fake.set("amoruh:products", originalProducts);
  before = snapshot();
  await assert.rejects(
    correctHistorySale({ ...move, sessionId: "wrong-session" }),
    /real LIVE/,
  );
  assert.equal(snapshot(), before);
  for (const status of ["canceled", "refunded", "returned"] as const)
    assert.equal(
      canCorrectHistorySale(f.session, { ...f.sale, status }),
      false,
    );
  const outcomes = await Promise.allSettled(
    ["a", "b"].map((x) =>
      correctHistorySale({ ...move, idempotencyKey: "concurrent-" + x }),
    ),
  );
  assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1);
  assert.equal((await inventoryAvailability("p1")).available, 4);
  assert.equal((await inventoryAvailability("p2")).available, 2);
  // Settlement racing a product change must force reload, with no partial swap.
  f = await fixture();
  const evaluate = fake.eval.bind(fake);
  let raced = false;
  fake.eval = async (script, keys, args) => {
    if (!raced && script.includes("return 'KEY_REUSED'")) {
      raced = true;
      fake.eval = evaluate;
      await settleSale(f.sale.id, "paid", { manual: true, reason: "race" });
    }
    return evaluate(script, keys, args);
  };
  await assert.rejects(
    correctHistorySale({
      ...f.input,
      newProductId: "p2",
      stockCorrectionConfirmed: true,
    }),
    /changed/,
  );
  fake.eval = evaluate;
  assert.equal((await inventoryAvailability("p1")).available, 2);
  assert.equal((await inventoryAvailability("p2")).available, 4);
  // Auth, same-origin, strict field whitelist, versions and invalid prices.
  process.env.SITE_PASSCODE = "test-only";
  process.env.AUTH_COOKIE_SECRET = "history-test";
  const { computeAuthToken } = await import("../src/lib/auth");
  const cookie = "amoruh_auth=" + (await computeAuthToken());
  const { NextRequest } = await import("next/server");
  const { POST } = await import("../src/app/api/live/history-edit/route");
  const req = (body: unknown, auth = true, origin = "https://amoruh.test") =>
    new NextRequest("https://amoruh.test/api/live/history-edit", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(auth ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  f = await fixture();
  before = snapshot();
  assert.equal((await POST(req(f.input, false))).status, 401);
  assert.equal(
    (await POST(req(f.input, true, "https://evil.test"))).status,
    403,
  );
  for (const body of [
    { ...f.input, newQuantity: 3 },
    { ...f.input, newPrice: -1 },
    { ...f.input, newPrice: 1.234 },
    { ...f.input, reason: "" },
    { ...f.input, expectedVersion: undefined },
  ])
    assert.equal((await POST(req(body))).status, 400);
  assert.equal(snapshot(), before);
  assert.equal((await POST(req(f.input))).status, 200);
  console.log(
    "LIVE History corrections: active/ended manual/provisional/paid/legacy; price/profit; FIFO product swaps; exact-once retries; confirmed aggregates; presentation/index preservation; terminal guards; settlement races; stock/storage failures and auth/CSRF passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
