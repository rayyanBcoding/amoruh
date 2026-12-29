import assert from "node:assert/strict";
import { installFakeRedis, FakeRedis } from "./support/fake-redis";
import seed from "../data/products.json";
import type { Product } from "../src/lib/types";
import type { SaleRecord } from "../src/lib/sales-analytics";
const app = installFakeRedis(),
  tt = new FakeRedis();
(
  globalThis as unknown as { __amoruhTiktokRedis: unknown }
).__amoruhTiktokRedis = tt;
async function main() {
  const live = await import("../src/lib/live-db"),
    core = await import("../src/lib/provisional-live"),
    sales = await import("../src/lib/sales-analytics");
  const { KEYS } = await import("../src/lib/intake-db"),
    { K } = await import("../src/lib/tiktok/records"),
    { tiktokKey } = await import("../src/lib/tiktok/config");
  const { previewRoomUnlink, unlinkSessionRoom, roomUnlinkScope } =
    await import("../src/lib/live-room-unlink");
  const { reconcileSession } = await import("../src/lib/tiktok/reconciliation");
  const { getSessionLink, getRoomSession } =
    await import("../src/lib/tiktok/matches");
  const snapshot = (r = app) =>
    JSON.stringify([
      [...r.strings],
      [...r.lists],
      [...r.zsets].map(([k, v]) => [k, [...v]]),
    ]);
  const fixture = async (number = 139) => {
    for (const r of [app, tt]) {
      r.strings.clear();
      r.lists.clear();
      r.zsets.clear();
    }
    await app.set("amoruh:products", [
      { ...seed[0], id: "p1", sku: "one", inventory: 5, cost: 12 },
    ] as Product[]);
    await app.set(KEYS.inventoryTransactions, []);
    const s = await live.startLiveSession(
      `12/${number === 138 ? "24" : "26"}(#${number} NIGHT)`,
      "Operator",
      "provisional",
    );
    await app.set(core.PL.session(s.id), {
      ...s,
      startedAt: `2026-12-${number === 138 ? "25" : "27"}T01:00:00.000Z`,
    });
    for (const roomId of ["7716768263543311134", "correct"])
      await tt.set(K.room(roomId), { roomId });
    await core.bindSessionRoom(s.id, "7716768263543311134");
    await live.patchSessionState(s.id, { currentProductId: "p1" });
    const entry = await live.goLiveRecordSale({
      sessionId: s.id,
      productId: "p1",
      quantity: 1,
      winningBid: 27,
      operator: "Operator",
      idempotencyKey: "create-fixture-sale",
      expectedAuctionNumber: 1,
    });
    await live.endLiveSession(s.id);
    await app.set("unrelated", { sentinel: true });
    await tt.set(K.order("dec7-original"), { amount: 605373, untouched: true });
    await tt.set(K.match("7716768263543311134", "1"), {
      productId: "original-dec7-product",
    });
    const p = await previewRoomUnlink(s.id);
    return {
      session: (await live.getSession(s.id))!,
      sale: (await sales.getSaleRecordById(entry.saleId!))!,
      preview: p,
      input: {
        sessionId: s.id,
        previewHash: p.previewHash,
        confirmationName: p.session.name,
        operator: "Operator",
        reason: "Wrong old TikTok room linked",
      },
    };
  };
  for (const n of [138, 139]) {
    const f = await fixture(n);
    assert.deepEqual(f.preview.issues, []);
    assert.equal(f.preview.entries, 1);
    assert.equal(f.preview.provisional, 1);
    const before = snapshot(),
      ttBefore = snapshot(tt);
    await previewRoomUnlink(f.session.id);
    assert.equal(snapshot(), before);
    assert.equal(snapshot(tt), ttBefore, "preview is read-only");
    const products = await app.get("amoruh:products"),
      ledger = await app.get(KEYS.inventoryTransactions),
      original = await app.get<SaleRecord>(sales.saleKeyOf(f.sale.id)),
      orders = await tt.get(K.order("dec7-original")),
      match = await tt.get(K.match("7716768263543311134", "1"));
    const result = await unlinkSessionRoom(f.input);
    assert.equal(result.unlinked, true);
    const binding = await app.get<{ roomId: null; unlink: { phase: string } }>(
      core.PL.binding(f.session.id),
    );
    assert.equal(binding!.roomId, null);
    assert.equal(binding!.unlink.phase, "complete");
    assert.deepEqual(await app.get("amoruh:products"), products);
    assert.deepEqual(await app.get(KEYS.inventoryTransactions), ledger);
    const updated = await app.get<SaleRecord>(sales.saleKeyOf(f.sale.id));
    assert.deepEqual(updated, {
      ...original!,
      saleVersion: original!.saleVersion + 1,
      provisional: { ...original!.provisional!, roomId: null },
    });
    assert.deepEqual(await tt.get(K.order("dec7-original")), orders);
    assert.deepEqual(await tt.get(K.match("7716768263543311134", "1")), match);
    assert.equal(await getRoomSession("7716768263543311134"), null);
    assert.deepEqual((await getSessionLink(f.session.id))!.roomIds, []);
    assert.equal(
      await app.get(tiktokKey("live_commitment_room:7716768263543311134")),
      null,
    );
    const applied = snapshot();
    await unlinkSessionRoom(f.input);
    assert.equal(
      snapshot(),
      applied,
      "replay has no repeated metadata/inventory changes",
    );
    // A stale secondary association cannot cause the old room to be auto-adopted.
    await tt.set(K.sessionLink(f.session.id), {
      schema: 1,
      sessionId: f.session.id,
      roomIds: ["7716768263543311134"],
      updatedAt: "stale",
    });
    await reconcileSession(f.session.id);
    assert.equal(
      (await app.get<{ roomId: null }>(core.PL.binding(f.session.id)))!.roomId,
      null,
    );
    await core.bindSessionRoom(f.session.id, "correct");
    assert.equal(
      (await app.get<{ roomId: string }>(core.PL.binding(f.session.id)))!
        .roomId,
      "correct",
    );
  }
  // Scope, preview changes, settlement evidence, active sessions and unchanged stock.
  let f = await fixture();
  assert.equal(roomUnlinkScope({ ...f.session, name: "12/26 (#137)" }), false);
  assert.equal(
    roomUnlinkScope({ ...f.session, startedAt: "2026-12-01T01:00:00Z" }),
    false,
  );
  for (const patch of [
    {
      status: "completed",
      provisional: { ...f.sale.provisional!, state: "finalized" },
    },
    { provisional: { ...f.sale.provisional!, orderId: "paid-order" } },
  ]) {
    await app.set(sales.saleKeyOf(f.sale.id), { ...f.sale, ...patch });
    const p = await previewRoomUnlink(f.session.id);
    assert.ok(p.issues.some((i) => i.includes("settled")));
    const before = snapshot();
    await assert.rejects(
      unlinkSessionRoom({ ...f.input, previewHash: p.previewHash }),
      /settled/,
    );
    assert.equal(snapshot(), before);
  }
  f = await fixture();
  await app.set(sales.saleKeyOf(f.sale.id), { ...f.sale, price: 28 });
  await assert.rejects(unlinkSessionRoom(f.input), /Preview changed/);
  f = await fixture();
  await app.set(core.PL.session(f.session.id), {
    ...f.session,
    status: "active",
  });
  const active = await previewRoomUnlink(f.session.id);
  await assert.rejects(
    unlinkSessionRoom({ ...f.input, previewHash: active.previewHash }),
    /inactive/,
  );
  // A settlement wins atomically or unlink wins; never unlink a newly settled sale.
  f = await fixture();
  const evaluate = app.eval.bind(app);
  let raced = false;
  app.eval = async (script, keys, args) => {
    if (!raced && keys[0]?.includes("room_unlink_idem")) {
      raced = true;
      app.eval = evaluate;
      await core.settleSale(f.sale.id, "paid", {
        manual: true,
        reason: "in flight",
      });
    }
    return evaluate(script, keys, args);
  };
  await assert.rejects(unlinkSessionRoom(f.input), /changed/);
  app.eval = evaluate;
  assert.equal(
    (await app.get<{ roomId: string }>(core.PL.binding(f.session.id)))!.roomId,
    "7716768263543311134",
  );
  // Separate TikTok DB outage leaves a blocking tombstone; same request resumes safely.
  f = await fixture();
  const ttEval = tt.eval.bind(tt);
  tt.eval = async () => {
    throw Error("TikTok store offline");
  };
  await assert.rejects(unlinkSessionRoom(f.input), /offline/);
  assert.equal(
    (await app.get<{ roomId: null; unlink: { phase: string } }>(
      core.PL.binding(f.session.id),
    ))!.unlink.phase,
    "blocked",
  );
  await assert.rejects(
    core.bindSessionRoom(f.session.id, "correct"),
    /pending/,
  );
  const blockedSales = await app.get(sales.saleKeyOf(f.sale.id));
  await reconcileSession(f.session.id);
  assert.deepEqual(await app.get(sales.saleKeyOf(f.sale.id)), blockedSales);
  tt.eval = ttEval;
  await unlinkSessionRoom(f.input);
  assert.equal(
    (await app.get<{ unlink: { phase: string } }>(
      core.PL.binding(f.session.id),
    ))!.unlink.phase,
    "complete",
  );
  // A foreign owner's room association must not be removed.
  f = await fixture();
  await tt.set(K.roomSession("7716768263543311134"), {
    sessionId: "dec7",
    roomId: "7716768263543311134",
  });
  await app.set(tiktokKey("live_commitment_room:7716768263543311134"), {
    sessionId: "dec7",
  });
  const p = await previewRoomUnlink(f.session.id);
  await unlinkSessionRoom({ ...f.input, previewHash: p.previewHash });
  assert.equal(
    (await getRoomSession("7716768263543311134"))!.sessionId,
    "dec7",
  );
  assert.deepEqual(
    await app.get(tiktokKey("live_commitment_room:7716768263543311134")),
    { sessionId: "dec7" },
  );
  // Route authentication, same-origin and input validation.
  process.env.SITE_PASSCODE = "test-only";
  process.env.AUTH_COOKIE_SECRET = "unlink-fixture";
  const { computeAuthToken } = await import("../src/lib/auth");
  const cookie = "amoruh_auth=" + (await computeAuthToken());
  const { NextRequest } = await import("next/server"),
    { GET, POST } =
      await import("../src/app/api/internal/live-room-unlink/route");
  const req = (
    body: unknown,
    authenticated = true,
    origin = "https://amoruh.test",
  ) =>
    new NextRequest("https://amoruh.test/api/internal/live-room-unlink", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        ...(authenticated ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });
  assert.equal(
    (
      await GET(
        new NextRequest("https://amoruh.test/api/internal/live-room-unlink"),
      )
    ).status,
    401,
  );
  assert.equal((await POST(req({}, false))).status, 401);
  assert.equal((await POST(req({}, true, "https://evil.test"))).status, 403);
  assert.equal((await POST(req({ sessionId: "x", newPrice: 0 }))).status, 400);
  console.log(
    "Scoped #138/#139 unlink: read-only canonical preview; primary/sale/claim and secondary link cleanup; unchanged inventory/cost/price/orders/matches; safe retry/relink; settlement race and evidence refusal; separate-DB outage/resume; foreign owners; auth/CSRF passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
