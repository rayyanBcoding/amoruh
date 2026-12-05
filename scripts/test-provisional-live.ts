// npx tsx scripts/test-provisional-live.ts — executes real Lua against fake Redis.
import assert from "node:assert/strict";
import { installFakeRedis } from "./support/fake-redis";
import seed from "../data/products.json";
import type { Product } from "../src/lib/types";
const fake = installFakeRedis();
(
  globalThis as unknown as { __amoruhTiktokRedis: unknown }
).__amoruhTiktokRedis = fake;
async function main() {
  const { GET: reconcileGet, POST: reconcilePost } =
    await import("../src/app/api/internal/live-reconciliation/route");
  const { NextRequest } = await import("next/server");
  for (const handler of [reconcileGet, reconcilePost])
    assert.equal(
      (
        await handler(
          new NextRequest("http://localhost/api/internal/live-reconciliation"),
        )
      ).status,
      401,
    );
  const live = await import("../src/lib/live-db"),
    core = await import("../src/lib/provisional-live");
  const { getSaleRecordById, editSale } =
    await import("../src/lib/sales-analytics");
  const { KEYS } = await import("../src/lib/intake-db");
  const { importOrders } = await import("../src/lib/tiktok/order-store");
  const { reconcileSession } = await import("../src/lib/tiktok/reconciliation");
  const products = [
    {
      ...seed[0],
      id: "p1",
      sku: "code1",
      barcode: "code1",
      inventory: 4,
      cost: 10,
    },
    {
      ...seed[0],
      id: "p2",
      sku: "code2",
      barcode: "code2",
      inventory: 2,
      cost: 20,
    },
  ] as Product[];
  await fake.set("amoruh:products", products);
  await fake.set(KEYS.pos, [
    { id: "po1", shippingCost: 4, totalExpectedQty: 4 },
  ]);
  await fake.set(KEYS.lots("p1"), [
    {
      id: "lot1",
      productId: "p1",
      poId: "po1",
      poLineId: "line1",
      unitCost: 10,
      receivedQuantity: 4,
      receivedDate: "2026-12-01",
    },
  ]);
  await fake.set(KEYS.inventoryTransactions, [
    {
      id: "receive1",
      productId: "p1",
      lotId: "lot1",
      poId: "po1",
      quantityDelta: 4,
      reason: "po_receiving",
    },
  ]);
  const s = await live.startLiveSession(
    "New TikTok Live",
    "Test",
    "provisional",
  );
  await fake.set(core.PL.sequence(s.id), 26);
  const { POST: scan } = await import("../src/app/api/live/scan/route");
  for (const barcode of ["code2", "code1"]) {
    const result = await scan(
      new Request("http://localhost/api/live/scan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ barcode }),
      }),
    );
    assert.equal(result.status, 200);
  }
  assert.equal(await core.currentAuctionNumber(s.id), 27);
  assert.equal((await core.committedSales(s.id)).length, 0);
  const saleInput = {
    sessionId: s.id,
    productId: "p1",
    quantity: 1,
    winningBid: 42,
    operator: "Test",
    idempotencyKey: "record27",
    expectedAuctionNumber: 27,
  };
  const recorded = await live.goLiveRecordSale(saleInput);
  assert.equal(recorded.liveOrderNumber, 27);
  assert.deepEqual(await live.goLiveRecordSale(saleInput), recorded);
  let sale = (await getSaleRecordById(recorded.saleId!))!;
  assert.equal(sale.status, "provisional");
  assert.equal(sale.landedCostAtSale, 11);
  assert.deepEqual(await core.inventoryAvailability("p1"), {
    available: 3,
    reserved: 1,
    onHand: 4,
  });
  const { getInventoryValuation } = await import("../src/lib/dashboard-db");
  const valuation = await getInventoryValuation(
    (await fake.get("amoruh:products")) as Product[],
  );
  assert.equal(
    valuation.totalValue,
    84,
    "reserved physical stock retains its frozen cost in valuation",
  );
  assert.equal(valuation.reservedUnits, 1);
  let stats = await live.getSessionStats(s.id);
  assert.equal(stats.provisionalRevenue, 42);
  assert.equal(stats.provisionalGrossProfit, 31);
  assert.equal(stats.revenue, 0);
  const noInput = {
    sessionId: s.id,
    productId: "p1",
    operator: "Test",
    idempotencyKey: "no28",
    expectedAuctionNumber: 28,
  };
  const no = await live.goLiveRecordNoSale(noInput);
  assert.equal(no.liveOrderNumber, 28);
  assert.deepEqual(await live.goLiveRecordNoSale(noInput), no);
  assert.equal(await core.currentAuctionNumber(s.id), 29);
  assert.equal((await core.committedSales(s.id)).length, 1);
  const attempts = await Promise.allSettled(
    ["a", "b"].map((id) =>
      live.goLiveRecordSale({
        ...saleInput,
        idempotencyKey: "race29" + id,
        expectedAuctionNumber: 29,
      }),
    ),
  );
  assert.equal(
    attempts.filter((r) => r.status === "fulfilled").length,
    1,
    "different requests cannot both resolve auction29",
  );
  const second = (await core.committedSales(s.id)).find(
    (s) => s.liveOrderNumber === 29,
  )!;
  assert.deepEqual(await core.inventoryAvailability("p1"), {
    available: 2,
    reserved: 2,
    onHand: 4,
  });
  const raw = (
    id: string,
    sku: string,
    status: string,
    paid: boolean,
    update: number,
    price = "42",
    room = "room1",
    quantity = 1,
  ) => ({
    id,
    order_type: "AUCTION",
    status,
    paid_time: paid ? 10 : 0,
    create_time: 1,
    update_time: update,
    line_items: [
      {
        id: "line-" + id,
        room_id: room,
        seller_sku: sku,
        sale_price: price,
        currency: "USD",
        quantity,
      },
    ],
  });
  await importOrders([raw("tt27", "27", "AWAITING_SHIPMENT", true, 1)]);
  await core.bindSessionRoom(s.id, "room1");
  // Ambiguous price, quantity, and unpaid-open imports must not consume/release stock.
  for (const observation of [
    raw("tt27", "27", "UNPAID", false, 2),
    raw("tt27", "27", "AWAITING_SHIPMENT", true, 3, "99"),
    raw("tt27", "27", "AWAITING_SHIPMENT", true, 4, "42", "room1", 2),
  ]) {
    await importOrders([observation]);
    await reconcileSession(s.id);
    assert.equal(
      (await getSaleRecordById(recorded.saleId!))!.status,
      "provisional",
    );
    assert.deepEqual(await core.inventoryAvailability("p1"), {
      available: 2,
      reserved: 2,
      onHand: 4,
    });
  }
  await importOrders([raw("tt27", "27", "AWAITING_SHIPMENT", true, 5)]);
  const beforePaid = JSON.stringify(await fake.get(KEYS.inventoryTransactions));
  await reconcileSession(s.id);
  sale = (await getSaleRecordById(recorded.saleId!))!;
  assert.equal(sale.status, "completed");
  assert.equal(sale.provisional?.state, "finalized");
  assert.equal(
    JSON.stringify(await fake.get(KEYS.inventoryTransactions)),
    beforePaid,
    "paid does not consume lots a second time",
  );
  assert.deepEqual(await core.inventoryAvailability("p1"), {
    available: 2,
    reserved: 1,
    onHand: 3,
  });
  stats = await live.getSessionStats(s.id);
  assert.equal(stats.revenue, 42);
  assert.equal(stats.provisionalRevenue, 42);
  await importOrders([raw("tt27", "27", "AWAITING_SHIPMENT", true, 1)]);
  await reconcileSession(s.id);
  assert.equal((await core.committedSales(s.id)).length, 2);
  await importOrders([raw("tt29", "29", "CANCELLED", false, 2)]);
  await reconcileSession(s.id);
  assert.equal((await getSaleRecordById(second.id))!.status, "canceled");
  assert.deepEqual(await core.inventoryAvailability("p1"), {
    available: 3,
    reserved: 0,
    onHand: 3,
  });
  const released = JSON.stringify(await fake.get(KEYS.inventoryTransactions));
  await reconcileSession(s.id);
  assert.equal(
    JSON.stringify(await fake.get(KEYS.inventoryTransactions)),
    released,
  );
  await importOrders([raw("tt27", "27", "REFUNDED", true, 6)]);
  await reconcileSession(s.id);
  assert.equal((await getSaleRecordById(sale.id))!.status, "refunded");
  assert.equal((await core.inventoryAvailability("p1")).available, 3);
  stats = await live.getSessionStats(s.id);
  assert.equal(stats.revenue, 0);
  await importOrders([raw("tt27", "27", "RETURNED", true, 7)]);
  await reconcileSession(s.id);
  assert.equal((await getSaleRecordById(sale.id))!.status, "returned");
  assert.equal((await core.inventoryAvailability("p1")).available, 3);
  await core.settleSale(sale.id, "restock", {
    manual: true,
    reason: "Physically inspected; sellable",
  });
  await core.settleSale(sale.id, "restock", { manual: true, reason: "Retry" });
  assert.equal(
    (await core.inventoryAvailability("p1")).available,
    4,
    "return restocks original commitment only once",
  );
  await importOrders([raw("tt27", "27", "AWAITING_SHIPMENT", true, 1)]);
  await reconcileSession(s.id);
  assert.equal(
    (await getSaleRecordById(sale.id))!.status,
    "returned",
    "old import cannot regress return",
  );
  await assert.rejects(
    editSale({
      saleId: sale.id,
      price: 45,
      idempotencyKey: "legacy-edit",
      operator: "Test",
    } as Parameters<typeof editSale>[0]),
    /reconciliation/,
  );
  // Pending orders may settle AFTER ending the Live; ordinary historical edits remain locked.
  const endInput = {
    ...saleInput,
    productId: "p2",
    expectedAuctionNumber: 30,
    idempotencyKey: "pending30",
    winningBid: 20,
  };
  await live.patchSessionState(s.id, { currentProductId: "p2" });
  const endedPending = await live.goLiveRecordSale(endInput);
  await live.endLiveSession(s.id);
  await importOrders([raw("tt30", "30", "CANCELLED", false, 5, "20")]);
  await reconcileSession(s.id);
  assert.equal(
    (await getSaleRecordById(endedPending.saleId!))!.status,
    "canceled",
  );
  assert.equal((await core.inventoryAvailability("p2")).available, 2);
  // Same seller_sku in another room is independent. Room ownership cannot be reused.
  const s2 = await live.startLiveSession("Another room", "Test", "provisional");
  await live.patchSessionState(s2.id, { currentProductId: "p2" });
  const q = await live.goLiveRecordSale({
    ...saleInput,
    sessionId: s2.id,
    productId: "p2",
    winningBid: 20,
    expectedAuctionNumber: 1,
    idempotencyKey: "room2sale",
  });
  await importOrders([
    raw("other", "1", "AWAITING_SHIPMENT", true, 6, "20", "room2"),
  ]);
  await assert.rejects(
    core.bindSessionRoom(s2.id, "room1"),
    /already linked|already claimed/,
  );
  await core.bindSessionRoom(s2.id, "room2");
  await reconcileSession(s2.id);
  assert.equal((await getSaleRecordById(q.saleId!))!.status, "completed");
  // Oversold units have no invented stock to release.
  await fake.set(
    "amoruh:products",
    (await fake.get<Product[]>("amoruh:products"))!.map((p) =>
      p.id === "p2" ? { ...p, inventory: 0 } : p,
    ),
  );
  const over = await live.goLiveRecordSale({
    ...saleInput,
    sessionId: s2.id,
    productId: "p2",
    quantity: 3,
    winningBid: 30,
    expectedAuctionNumber: 2,
    idempotencyKey: "oversold",
    allowOversell: true,
  });
  await core.settleSale(over.saleId!, "cancelled", {
    manual: true,
    reason: "Unpaid",
  });
  assert.equal((await core.inventoryAvailability("p2")).available, 0);
  // Manual fallback is explicit at session start, never silently caused by an API outage.
  await live.endLiveSession(s2.id);
  const manual = await live.startLiveSession("Manual", "Test", "manual");
  await live.patchSessionState(manual.id, { currentProductId: "p1" });
  const m = await live.goLiveRecordSale({
    ...saleInput,
    sessionId: manual.id,
    expectedAuctionNumber: 1,
    idempotencyKey: "manual",
  });
  assert.equal((await getSaleRecordById(m.saleId!))!.status, "completed");
  assert.equal((await live.getSessionStats(manual.id)).revenue, 42);
  console.log(
    "Provisional LIVE:staging #27, sale/no-sale numbering, reservation/onHand/cost/totals, duplicate/concurrent submit, paid/cancel/refund/return, explicit restock, older imports, ended-session reconciliation, room isolation, oversell and manual fallback passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
