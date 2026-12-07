import assert from "node:assert/strict";
import { installFakeRedis, FakeRedis } from "./support/fake-redis";
import seed from "../data/products.json";
import type { Product } from "../src/lib/types";
import type { SaleRecord } from "../src/lib/sales-analytics";
import type { InventoryTransaction } from "../src/lib/intake-types";
const fake = installFakeRedis(),
  tt = new FakeRedis();
(
  globalThis as unknown as { __amoruhTiktokRedis: unknown }
).__amoruhTiktokRedis = tt;
async function main() {
  const recovery = await import("../src/lib/live-manual-recovery");
  const { PL, settleSale, bindSessionRoom, inventoryAvailability } =
    await import("../src/lib/provisional-live");
  const { KEYS } = await import("../src/lib/intake-db");
  const salesDb = await import("../src/lib/sales-analytics");
  const live = await import("../src/lib/live-db");
  const { reconcileSession, reconcileImportedRooms } =
    await import("../src/lib/tiktok/reconciliation");
  const id = "live_dec6_129",
    saleId = (i: number) => "sale_recovery_" + String(i).padStart(3, "0");
  const session = {
    id,
    name: recovery.RECOVERY_NAME,
    status: "ended",
    saleWorkflow: "provisional",
    operator: "Original",
    startedAt: "2026-12-07T01:00:00.000Z",
    endedAt: "2026-12-07T04:00:00.000Z",
  };
  const setup = async () => {
    fake.strings.clear();
    fake.zsets.clear();
    fake.lists.clear();
    tt.strings.clear();
    tt.zsets.clear();
    tt.lists.clear();
    const products = [
      {
        ...seed[0],
        id: "p1",
        name: "Original",
        sku: "old",
        inventory: 85,
        cost: 20,
      },
      {
        ...seed[0],
        id: "p2",
        name: "Replacement",
        sku: "new",
        inventory: 20,
        cost: 40,
      },
      {
        ...seed[0],
        id: "p3",
        name: "No lot",
        sku: "legacy",
        inventory: 4,
        cost: 5,
      },
    ] as Product[];
    await fake.set("amoruh:products", products);
    await fake.set(PL.session(id), session);
    await fake.set(PL.sequence(id), 219);
    await fake.zadd("amoruh:live:sessions_index", { score: 1, member: id });
    await fake.set(KEYS.pos, [
      { id: "po1", shippingCost: 0, totalExpectedQty: 301 },
      { id: "po2", shippingCost: 0, totalExpectedQty: 20 },
    ]);
    const lot = (
      id: string,
      productId: string,
      poId: string,
      qty: number,
      cost: number,
      date: string,
    ) => ({
      id,
      productId,
      poId,
      poLineId: "line-" + id,
      receivedQuantity: qty,
      unitCost: cost,
      receivedDate: date,
    });
    await fake.set(KEYS.lots("p1"), [
      lot("l1", "p1", "po1", 1, 10, "2026-12-01"),
      lot("l2", "p1", "po1", 300, 20, "2026-12-02"),
    ]);
    await fake.set(KEYS.lots("p2"), [
      lot("l3", "p2", "po2", 20, 40, "2026-12-03"),
    ]);
    const tx: InventoryTransaction[] = [
      {
        id: "receipt-l1",
        productId: "p1",
        lotId: "l1",
        poId: "po1",
        poLineId: "line-l1",
        quantityDelta: 1,
        reason: "po_receiving",
        saleId: null,
        receivingEventId: "r1",
        operator: "Intake",
        timestamp: "2026-12-01",
      },
      {
        id: "receipt-l2",
        productId: "p1",
        lotId: "l2",
        poId: "po1",
        poLineId: "line-l2",
        quantityDelta: 300,
        reason: "po_receiving",
        saleId: null,
        receivingEventId: "r1",
        operator: "Intake",
        timestamp: "2026-12-02",
      },
      {
        id: "receipt-l3",
        productId: "p2",
        lotId: "l3",
        poId: "po2",
        poLineId: "line-l3",
        quantityDelta: 20,
        reason: "po_receiving",
        saleId: null,
        receivingEventId: "r2",
        operator: "Intake",
        timestamp: "2026-12-03",
      },
    ];
    for (let i = 0; i < 217; i++) {
      const productId = i === 2 ? "p3" : "p1",
        quantity = i === 0 ? 2 : 1,
        committed = i === 1 ? 0 : quantity;
      const allocations =
        i === 0
          ? [
              { lotId: "l1", poId: "po1", poLineId: "line-l1", quantity: 1 },
              { lotId: "l2", poId: "po1", poLineId: "line-l2", quantity: 1 },
            ]
          : i === 1 || i === 2
            ? []
            : [{ lotId: "l2", poId: "po1", poLineId: "line-l2", quantity: 1 }];
      const auction = i === 11 ? 11 : i + 1;
      const sale: SaleRecord = {
        id: saleId(i),
        productId,
        sku: productId === "p3" ? "legacy" : "old",
        price: i === 0 ? 42 : 30,
        quantity,
        status: "provisional",
        soldAt: "2026-12-07T02:00:00.000Z",
        landedCostAtSale: i === 0 ? 15 : i === 1 ? null : i === 2 ? 5 : 20,
        lotId: allocations[0]?.lotId ?? null,
        liveSessionId: id,
        presentationId: "pres_" + i,
        saleVersion: 0,
        originalPrice: null,
        correctedAt: null,
        correctedBy: null,
        canceledAt: null,
        canceledBy: null,
        liveOrderNumber: auction,
        oversoldQuantity: quantity - committed || null,
        provisional: {
          engine: "v1",
          source: "tiktok",
          state: "reserved",
          auctionNumber: auction,
          sellerSku: String(auction),
          roomId: "room1",
          committedQuantity: committed,
          allocations,
        },
      };
      await fake.set(salesDb.saleKeyOf(sale.id), sale);
      await fake.zadd(PL.sales(id), { score: i, member: sale.id });
      await fake.zadd("amoruh:live:reserved_sales", {
        score: i,
        member: sale.id,
      });
      await fake.zadd("amoruh:sales:all", { score: i, member: sale.id });
      await fake.zadd("amoruh:sales:by_product:" + productId, {
        score: i,
        member: sale.id,
      });
      await fake.set(salesDb.presentationKey("pres_" + i), {
        id: "pres_" + i,
        liveSessionId: id,
        productId,
        sku: sale.sku,
        quantity,
        outcome: "sold",
        saleId: sale.id,
        auctionNumber: auction,
        timestamp: sale.soldAt,
        operator: "Original",
      });
      await fake.zadd(salesDb.presentationsBySessionZsetKey(id), {
        score: i,
        member: "pres_" + i,
      });
      for (const a of allocations)
        tx.push({
          id: "reserved-" + i + "-" + a.lotId,
          productId,
          lotId: a.lotId,
          poId: a.poId,
          poLineId: a.poLineId,
          quantityDelta: -a.quantity,
          reason: "sale_reservation",
          saleId: sale.id,
          receivingEventId: null,
          operator: "Original",
          timestamp: sale.soldAt,
        });
    }
    await fake.set(KEYS.inventoryTransactions, tx);
    await fake.set(PL.binding(id), { roomId: "room1" });
    await fake.set("amoruh:tiktok:dev:live_commitment_room:room1", {
      sessionId: id,
    });
    await tt.set("amoruh:tiktok:dev:room:room1", { roomId: "room1" });
    await tt.set("amoruh:tiktok:dev:room_session:room1", {
      sessionId: id,
      roomId: "room1",
    });
    await tt.set("amoruh:tiktok:dev:session_link:" + id, {
      sessionId: id,
      roomIds: ["room1"],
    });
    await fake.set("amoruh:live:reconcile_cursor:" + id, 25);
    await fake.set(salesDb.saleKeyOf("unrelated"), {
      id: "unrelated",
      status: "completed",
      liveSessionId: "live_other",
      price: 123,
    });
    await fake.zadd("amoruh:live:reserved_sales", {
      score: 999,
      member: "unrelated-reservation",
    });
  };
  const snapshot = () =>
    JSON.stringify({
      strings: [...fake.strings],
      zsets: [...fake.zsets].map(([k, v]) => [k, [...v]]),
      lists: [...fake.lists],
      tt: [...tt.strings],
    });
  await setup();
  let preview = await recovery.previewManualRecovery();
  assert.equal(preview.issues.length, 0);
  assert.equal(preview.totals.entries, 217);
  assert.equal(preview.totals.committedUnits, 217);
  assert.equal(preview.totals.missingCost, 1);
  fake.written.clear();
  await recovery.previewManualRecovery();
  assert.equal(fake.written.size, 0, "preview must not write anything");
  assert.equal(recovery.RECOVERY_NAME, "12/06(#129 SUN NIGHT)");
  assert.equal(
    (await live.getOrderDetail(saleId(0)))!.editable,
    false,
    "no historical edits before conversion",
  );
  await fake.set(PL.session(id), {
    ...session,
    name: "12/06 (#129 SUN NIGHT)",
  });
  await assert.rejects(recovery.previewManualRecovery(), /exactly one/);
  await fake.set(PL.session(id), session);
  const input = {
    previewHash: preview.previewHash,
    confirmationName: recovery.RECOVERY_NAME,
    reason:
      "Auction sequence mistakes; confirm manually and correct exceptions",
    operator: "Admin",
  };
  let before = snapshot();
  await assert.rejects(
    recovery.finalizeManualRecovery({
      ...input,
      confirmationName: "wrong live",
    }),
    /exact LIVE/,
  );
  assert.equal(snapshot(), before);
  await assert.rejects(
    recovery.finalizeManualRecovery({ ...input, previewHash: "stale" }),
    /Preview changed/,
  );
  assert.equal(snapshot(), before);
  await fake.set(PL.session("other-same-name"), {
    ...session,
    id: "other-same-name",
  });
  await assert.rejects(recovery.previewManualRecovery(), /exactly one/);
  await fake.del(PL.session("other-same-name"));
  await fake.set(PL.session(id), { ...session, status: "active" });
  await assert.rejects(recovery.previewManualRecovery(), /completed/);
  await fake.set(PL.session(id), session);
  await fake.set(PL.session(id), {
    ...session,
    startedAt: "2025-12-07T01:00:00Z",
  });
  await assert.rejects(recovery.previewManualRecovery(), /December 6, 2026/);
  await fake.set(PL.session(id), session);
  await fake.zrem(PL.sales(id), saleId(0));
  assert.ok((await recovery.previewManualRecovery()).issues.length);
  await fake.zadd(PL.sales(id), { score: 0, member: saleId(0) });
  const originalTx = (await fake.get<InventoryTransaction[]>(
    KEYS.inventoryTransactions,
  ))!;
  await fake.set(
    KEYS.inventoryTransactions,
    originalTx.filter((t) => t.saleId !== saleId(3)),
  );
  preview = await recovery.previewManualRecovery();
  assert.ok(preview.issues.some((i) => i.includes("FIFO ledger")));
  await assert.rejects(
    recovery.finalizeManualRecovery({
      ...input,
      previewHash: preview.previewHash,
    }),
    /FIFO ledger/,
  );
  await fake.set(KEYS.inventoryTransactions, originalTx);
  for (const key of [
    recovery.recoveryAuditKey(id),
    salesDb.saleAuditKey(saleId(0)),
    "amoruh:version",
  ]) {
    await fake.set(key, "corrupt-type-or-counter");
    const cleanPreview = await recovery.previewManualRecovery();
    before = snapshot();
    await assert.rejects(
      recovery.finalizeManualRecovery({
        ...input,
        previewHash: cleanPreview.previewHash,
      }),
      /storage type/,
    );
    assert.equal(
      snapshot(),
      before,
      "invalid storage types must fail before any write",
    );
    await fake.del(key);
  }
  // A TikTok/manual settlement that was already in flight wins OR loses atomically.
  const evaluate = fake.eval.bind(fake);
  let raced = false;
  fake.eval = async (script, keys, args) => {
    if (!raced && script.includes("return 'KEY_REUSED'")) {
      raced = true;
      fake.eval = evaluate;
      await settleSale(saleId(216), "paid", {
        manual: true,
        reason: "in-flight settlement",
      });
    }
    return evaluate(script, keys, args);
  };
  await assert.rejects(recovery.finalizeManualRecovery(input), /changed/);
  assert.equal(
    ((await fake.get(PL.session(id))) as typeof session).saleWorkflow,
    "provisional",
  );
  assert.equal(
    (await salesDb.getSaleRecordById(saleId(216)))!.status,
    "completed",
  );
  assert.equal(
    (await salesDb.getSaleRecordById(saleId(0)))!.status,
    "provisional",
  );
  fake.eval = evaluate;
  await setup();
  preview = await recovery.previewManualRecovery();
  const apply = { ...input, previewHash: preview.previewHash };
  const productsBefore = await fake.get("amoruh:products"),
    ledgerBefore = await fake.get(KEYS.inventoryTransactions),
    otherBefore = await fake.get(salesDb.saleKeyOf("unrelated")),
    ttBefore = [...tt.strings],
    sequenceBefore = await fake.get(PL.sequence(id));
  const originals = await Promise.all(
    Array.from({ length: 217 }, (_, i) => salesDb.getSaleRecordById(saleId(i))),
  );
  assert.equal((await recovery.finalizeManualRecovery(apply)).entries, 217);
  assert.equal(
    (await recovery.finalizeManualRecovery(apply)).alreadyConverted,
    true,
  );
  assert.deepEqual(await fake.get("amoruh:products"), productsBefore);
  assert.deepEqual(await fake.get(KEYS.inventoryTransactions), ledgerBefore);
  assert.deepEqual(await fake.get(salesDb.saleKeyOf("unrelated")), otherBefore);
  assert.deepEqual([...tt.strings], ttBefore);
  assert.equal(await fake.get(PL.sequence(id)), sequenceBefore);
  assert.deepEqual(await fake.zrange("amoruh:live:reserved_sales", 0, -1), [
    "unrelated-reservation",
  ]);
  for (let i = 0; i < 217; i++) {
    const sale = (await salesDb.getSaleRecordById(saleId(i)))!,
      original = originals[i]!;
    assert.equal(sale.status, "completed");
    assert.equal(sale.provisional!.source, "manual");
    assert.equal(sale.provisional!.state, "finalized");
    for (const field of [
      "productId",
      "price",
      "quantity",
      "liveOrderNumber",
      "landedCostAtSale",
      "lotId",
    ] as const)
      assert.deepEqual(sale[field], original[field]);
    assert.deepEqual(
      sale.provisional!.allocations,
      original.provisional!.allocations,
    );
  }
  const stats = await live.getSessionStats(id);
  assert.equal(stats.revenue, 6522);
  assert.equal(stats.costOfGoods, 4315);
  assert.equal(stats.estimatedGrossProfit, 2177);
  assert.equal(stats.unitsSold, 218);
  assert.equal(stats.provisionalRevenue, undefined);
  assert.deepEqual(await fake.get(PL.aggregate("p1")), {
    completedSaleCount: 216,
    completedUnitsSold: 217,
    completedSalesRevenue: 6492,
  });
  const converted = snapshot();
  assert.equal((await reconcileSession(id)).disabled, true);
  await reconcileImportedRooms(["room1"]);
  assert.equal(
    snapshot(),
    converted,
    "auto import reconciliation must leave this session untouched",
  );
  await assert.rejects(
    settleSale(saleId(0), "cancelled", { manual: true, reason: "wrong path" }),
    /dedicated manual recovery/,
  );
  await assert.rejects(bindSessionRoom(id, "room1"), /disabled/);
  await assert.rejects(
    salesDb.editSale({
      saleId: saleId(0),
      newPrice: 45,
      operator: "Admin",
      idempotencyKey: "legacy-edit-recovery",
    }),
    /reconciliation/,
  );
  // The ordinary History edit/cancel routes delegate only this scope to the
  // guarded engine; no low-level legacy historical guard is removed.
  process.env.SITE_PASSCODE = "test-only";
  process.env.AUTH_COOKIE_SECRET = "recovery-test";
  const authModule = await import("../src/lib/auth");
  const authCookie = "amoruh_auth=" + (await authModule.computeAuthToken());
  const editRoute = await import("../src/app/api/live/edit-sale/route");
  const cancelRoute = await import("../src/app/api/live/cancel-sale/route");
  const request = (
    path: string,
    body: unknown,
    origin = "https://amoruh.test",
    authenticated = true,
  ) =>
    new Request("https://amoruh.test/api/live/" + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        ...(authenticated ? { cookie: authCookie } : {}),
      },
      body: JSON.stringify(body),
    });
  const historyEdit = {
    saleId: saleId(100),
    newPrice: 35.5,
    expectedVersion: 1,
    operator: "Admin",
    reason: "Correct from regular History",
    idempotencyKey: "history-price-100",
  };
  assert.equal((await live.getOrderDetail(saleId(100)))!.editable, true);
  assert.equal(
    (await live.getOrderDetail(saleId(100)))!.correctionMode,
    "manual_recovery",
  );
  before = snapshot();
  assert.equal(
    (
      await editRoute.POST(
        request("edit-sale", historyEdit, "https://amoruh.test", false),
      )
    ).status,
    401,
  );
  assert.equal(
    (
      await editRoute.POST(
        request("edit-sale", historyEdit, "https://evil.test"),
      )
    ).status,
    403,
  );
  assert.equal(
    (await editRoute.POST(request("edit-sale", { ...historyEdit, reason: "" })))
      .status,
    400,
  );
  assert.equal(
    (
      await editRoute.POST(
        request("edit-sale", { ...historyEdit, operator: "" }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await editRoute.POST(
        request("edit-sale", { ...historyEdit, expectedVersion: undefined }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await editRoute.POST(
        request("edit-sale", { ...historyEdit, newQuantity: 2 }),
      )
    ).status,
    409,
  );
  assert.deepEqual(JSON.parse(snapshot()), JSON.parse(before));
  const businessSnapshot = () => {
    const state = JSON.parse(snapshot());
    state.strings = state.strings.filter(
      ([key]: [string, unknown]) => key !== "amoruh:version",
    );
    return state;
  };
  const beforeHistoryStock = await fake.get("amoruh:products"),
    beforeHistoryLedger = await fake.get(KEYS.inventoryTransactions);
  let api: Response = await editRoute.POST(request("edit-sale", historyEdit));
  assert.equal(api.status, 200);
  assert.equal((await api.json()).sale.price, 35.5);
  assert.deepEqual(await fake.get("amoruh:products"), beforeHistoryStock);
  assert.deepEqual(
    await fake.get(KEYS.inventoryTransactions),
    beforeHistoryLedger,
  );
  const priceReplay = businessSnapshot();
  assert.equal(
    (await editRoute.POST(request("edit-sale", historyEdit))).status,
    200,
  );
  assert.deepEqual(businessSnapshot(), priceReplay);
  assert.equal(
    (
      await editRoute.POST(
        request("edit-sale", {
          ...historyEdit,
          idempotencyKey: "history-stale-100",
        }),
      )
    ).status,
    409,
  );
  const historyMove = {
    ...historyEdit,
    saleId: saleId(101),
    newPrice: 30,
    newProductId: "p2",
    stockCorrectionConfirmed: true,
    idempotencyKey: "history-product-101",
  };
  before = snapshot();
  assert.equal(
    (
      await editRoute.POST(
        request("edit-sale", {
          ...historyMove,
          stockCorrectionConfirmed: false,
        }),
      )
    ).status,
    400,
  );
  assert.deepEqual(JSON.parse(snapshot()), JSON.parse(before));
  const p1History = (await inventoryAvailability("p1")).available,
    p2History = (await inventoryAvailability("p2")).available;
  api = await editRoute.POST(request("edit-sale", historyMove));
  assert.equal(api.status, 200);
  let historySale = (await api.json()).sale;
  assert.equal(historySale.landedCostAtSale, 40);
  assert.equal(historySale.liveOrderNumber, 102);
  assert.equal((await inventoryAvailability("p1")).available, p1History + 1);
  assert.equal((await inventoryAvailability("p2")).available, p2History - 1);
  const historyCancel = {
    saleId: historySale.id,
    expectedVersion: historySale.saleVersion,
    operator: "Admin",
    reason: "Accidental extra via normal History",
    stockCorrectionConfirmed: true,
    idempotencyKey: "history-extra-101",
  };
  api = await cancelRoute.POST(request("cancel-sale", historyCancel));
  assert.equal(api.status, 200);
  historySale = (await api.json()).sale;
  assert.equal(historySale.status, "canceled");
  assert.equal((await inventoryAvailability("p2")).available, p2History);
  const cancelReplay = businessSnapshot();
  assert.equal(
    (await cancelRoute.POST(request("cancel-sale", historyCancel))).status,
    200,
  );
  assert.deepEqual(businessSnapshot(), cancelReplay);
  assert.equal(
    (await live.getOrderDetail(historySale.id))!.editable,
    false,
    "cancelled recovery record cannot restore stock twice",
  );
  await fake.set(PL.session("live_other"), {
    ...session,
    id: "live_other",
    name: "Other completed manual LIVE",
    saleWorkflow: "manual",
  });
  assert.equal((await live.getOrderDetail("unrelated"))!.editable, false);
  await assert.rejects(
    live.goLiveEditSale({
      saleId: "unrelated",
      newPrice: 124,
      operator: "Admin",
      idempotencyKey: "other-history-edit",
    }),
    /ended/,
  );
  const { POST: conversionOnly } =
    await import("../src/app/api/internal/live-manual-recovery/route");
  const { NextRequest: RequestType } = await import("next/server");
  api = await conversionOnly(
    new RequestType("https://amoruh.test/api/internal/live-manual-recovery", {
      method: "POST",
      headers: {
        cookie: authCookie,
        origin: "https://amoruh.test",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        action: "edit",
        operator: "Admin",
        reason: "wrong page",
      }),
    }),
  );
  assert.equal(api.status, 400);
  const correction = {
    sessionId: id,
    saleId: saleId(0),
    expectedVersion: 1,
    action: "edit" as const,
    newPrice: 43.29,
    operator: "Admin",
    reason: "Correct handwritten winning price",
    idempotencyKey: "correct-price-001",
  };
  const stockBefore = await fake.get("amoruh:products"),
    txBefore = await fake.get(KEYS.inventoryTransactions);
  await recovery.correctRecoveredSale(correction);
  assert.deepEqual(await fake.get("amoruh:products"), stockBefore);
  assert.deepEqual(await fake.get(KEYS.inventoryTransactions), txBefore);
  let sale = (await salesDb.getSaleRecordById(saleId(0)))!;
  assert.equal(sale.price, 43.29);
  assert.equal(sale.originalPrice, 42);
  assert.equal(sale.landedCostAtSale, 15);
  before = snapshot();
  assert.equal(
    (await recovery.correctRecoveredSale(correction)).replayed,
    true,
  );
  assert.equal(snapshot(), before);
  await assert.rejects(
    recovery.correctRecoveredSale({ ...correction, newPrice: 44 }),
    /key was already used/,
  );
  await assert.rejects(
    recovery.correctRecoveredSale({
      ...correction,
      idempotencyKey: "stale-different-key",
    }),
    /Sale changed/,
  );
  const cancel = {
    sessionId: id,
    saleId: saleId(3),
    expectedVersion: 1,
    action: "cancel" as const,
    operator: "Admin",
    reason: "Accidental extra sale; nothing sold",
    idempotencyKey: "cancel-extra-003",
    stockCorrectionConfirmed: true,
  };
  await assert.rejects(
    recovery.correctRecoveredSale({
      ...cancel,
      stockCorrectionConfirmed: false,
    }),
    /Explicit confirmation/,
  );
  const availableBefore = (await inventoryAvailability("p1")).available;
  await recovery.correctRecoveredSale(cancel);
  assert.equal(
    (await inventoryAvailability("p1")).available,
    availableBefore + 1,
  );
  assert.equal(
    (await salesDb.getSaleRecordById(saleId(3)))!.status,
    "canceled",
  );
  before = snapshot();
  await recovery.correctRecoveredSale(cancel);
  assert.equal(snapshot(), before);
  await assert.rejects(
    recovery.correctRecoveredSale({
      ...cancel,
      expectedVersion: 2,
      idempotencyKey: "cancel-again-003",
    }),
    /Only active confirmed/,
  );
  const move = {
    sessionId: id,
    saleId: saleId(0),
    expectedVersion: 2,
    action: "edit" as const,
    newProductId: "p2",
    operator: "Admin",
    reason: "Wrong product was recorded",
    idempotencyKey: "move-product-000",
    stockCorrectionConfirmed: true,
  };
  await fake.set("amoruh:sales:by_product:p2", "invalid-index-type");
  before = snapshot();
  await assert.rejects(recovery.correctRecoveredSale(move), /storage type/);
  assert.equal(snapshot(), before);
  await fake.del("amoruh:sales:by_product:p2");
  const p1 = (await inventoryAvailability("p1")).available,
    p2 = (await inventoryAvailability("p2")).available;
  await recovery.correctRecoveredSale(move);
  sale = (await salesDb.getSaleRecordById(saleId(0)))!;
  assert.equal(sale.productId, "p2");
  assert.equal(sale.price, 43.29);
  assert.equal(sale.quantity, 2);
  assert.equal(sale.liveOrderNumber, 1);
  assert.equal(sale.landedCostAtSale, 40);
  assert.equal((await inventoryAvailability("p1")).available, p1 + 2);
  assert.equal((await inventoryAvailability("p2")).available, p2 - 2);
  assert.equal(
    (
      (await fake.get(salesDb.presentationKey("pres_0"))) as {
        productId: string;
      }
    ).productId,
    "p2",
  );
  before = snapshot();
  await recovery.correctRecoveredSale(move);
  assert.equal(snapshot(), before);
  await recovery.correctRecoveredSale({
    ...move,
    expectedVersion: 3,
    newProductId: "p1",
    idempotencyKey: "move-back-000",
    reason: "Verify roundtrip FIFO correction",
  });
  sale = (await salesDb.getSaleRecordById(saleId(0)))!;
  assert.equal(sale.landedCostAtSale, 15);
  assert.equal((await inventoryAvailability("p1")).available, p1);
  assert.equal((await inventoryAvailability("p2")).available, p2);
  const oversoldBefore = (await inventoryAvailability("p1")).available;
  await recovery.correctRecoveredSale({
    ...cancel,
    saleId: saleId(1),
    idempotencyKey: "cancel-oversold-001",
  });
  assert.equal(
    (await inventoryAvailability("p1")).available,
    oversoldBefore,
    "oversold unit must never be invented on cancellation",
  );
  const legacyBefore = (await inventoryAvailability("p3")).available;
  await recovery.correctRecoveredSale({
    ...cancel,
    saleId: saleId(2),
    idempotencyKey: "cancel-no-lot-002",
  });
  assert.equal((await inventoryAvailability("p3")).available, legacyBefore + 1);
  await assert.rejects(
    recovery.correctRecoveredSale({
      ...correction,
      sessionId: "live_other",
      expectedVersion: 4,
      idempotencyKey: "foreign-session-000",
    }),
    /one recovery session/,
  );
  const held = (await salesDb.getSaleRecordById(saleId(4)))!;
  const rawProducts = await fake.get<Product[]>("amoruh:products");
  await fake.set(
    "amoruh:products",
    rawProducts!.map((p) => (p.id === "p2" ? { ...p, inventory: 0 } : p)),
  );
  before = snapshot();
  await assert.rejects(
    recovery.correctRecoveredSale({
      ...move,
      saleId: held.id,
      expectedVersion: 1,
      idempotencyKey: "insufficient-product-004",
    }),
    /Not enough/,
  );
  assert.equal(snapshot(), before);
  await fake.set("amoruh:products", rawProducts);
  const concurrent = await Promise.allSettled(
    ["a", "b"].map((key) =>
      recovery.correctRecoveredSale({
        ...move,
        saleId: saleId(5),
        expectedVersion: 1,
        idempotencyKey: "concurrent-move-" + key,
      }),
    ),
  );
  assert.equal(
    concurrent.filter((r) => r.status === "fulfilled").length,
    1,
    "only one simultaneous correction may change stock for the sale version",
  );
  const audit = (await fake.lrange(
    salesDb.saleAuditKey(saleId(0)),
    0,
    -1,
  )) as Record<string, unknown>[];
  assert.ok(audit.some((e) => e.action === "finalized_manual"));
  assert.ok(audit.some((e) => e.action === "manual_recovery_edit"));
  assert.equal(
    ((await fake.get(PL.session(id))) as { status: string }).status,
    "ended",
  );
  // Future sessions still follow the normal provisional flow.
  const future = await live.startLiveSession(
    "Future LIVE",
    "Admin",
    "provisional",
  );
  assert.equal(future.manualRecovery, undefined);
  await live.patchSessionState(future.id, { currentProductId: "p2" });
  const next = await live.goLiveRecordSale({
    sessionId: future.id,
    productId: "p2",
    quantity: 1,
    winningBid: 50,
    operator: "Admin",
    idempotencyKey: "future-provisional-sale",
    expectedAuctionNumber: 1,
  });
  assert.equal(
    (await salesDb.getSaleRecordById(next.saleId!))!.status,
    "provisional",
  );
  // Auth/CSRF on the dedicated API, and a read-only preview after conversion.
  process.env.SITE_PASSCODE = "test-only";
  process.env.AUTH_COOKIE_SECRET = "recovery-test";
  const { computeAuthToken } = await import("../src/lib/auth");
  const { NextRequest } = await import("next/server");
  const { GET, POST } =
    await import("../src/app/api/internal/live-manual-recovery/route");
  const url = "https://amoruh.test/api/internal/live-manual-recovery";
  assert.equal((await GET(new NextRequest(url))).status, 401);
  assert.equal(
    (await POST(new NextRequest(url, { method: "POST" }))).status,
    401,
  );
  const cookie = "amoruh_auth=" + (await computeAuthToken());
  assert.equal(
    (
      await POST(
        new NextRequest(url, {
          method: "POST",
          headers: { cookie, origin: "https://other.test" },
          body: "{}",
        }),
      )
    ).status,
    403,
  );
  before = snapshot();
  const response = await GET(new NextRequest(url, { headers: { cookie } }));
  assert.equal(response.status, 200);
  assert.equal(snapshot(), before);
  assert.equal(
    (await response.json()).session.manualRecovery.id,
    recovery.RECOVERY_ID,
  );
  console.log(
    "Manual recovery:217 entries atomically confirmed without stock/lot/cost/number/price changes; session/date/count/FIFO/preview/race guards; normal History edit/cancel API routing, scoped capabilities, once-only cancellation (including oversold/no-lot), price and product corrections, frozen audit, idempotency, unrelated/future sessions, TikTok exclusion and auth/CSRF passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
