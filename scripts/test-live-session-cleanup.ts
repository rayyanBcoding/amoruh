import assert from "node:assert/strict";
import { installFakeRedis, FakeRedis } from "./support/fake-redis";
const fake = installFakeRedis();
const tt = new FakeRedis();
(
  globalThis as unknown as { __amoruhTiktokRedis: unknown }
).__amoruhTiktokRedis = tt;

async function main() {
  const { deleteEmptyLiveSession } =
    await import("../src/lib/live-session-cleanup");
  const { PL } = await import("../src/lib/provisional-live");
  const {
    presentationKey,
    presentationsBySessionZsetKey,
    recordNoSale,
    recordSale,
  } = await import("../src/lib/sales-analytics");
  const { KEYS } = await import("../src/lib/intake-db");
  const id = "live_cleanup";
  const session = {
    id,
    name: "test december live",
    status: "ended",
    operator: "test",
    startedAt: "2026-12-01T12:00:00Z",
    endedAt: "2026-12-01T12:01:00Z",
  };
  const reset = async () => {
    fake.strings.clear();
    fake.zsets.clear();
    fake.lists.clear();
    tt.strings.clear();
    tt.zsets.clear();
    tt.lists.clear();
    await fake.set(PL.session(id), session);
    await fake.set(PL.state(id), {
      sessionId: id,
      currentProductId: "p1",
      queueIds: ["p2"],
    });
    await fake.zadd("amoruh:live:sessions_index", { score: 1, member: id });
    await fake.set("amoruh:products", [{ id: "p1", inventory: 9, cost: 10 }]);
    await fake.set(KEYS.inventoryTransactions, [
      { id: "unrelated", saleId: null, quantityDelta: 9 },
    ]);
    await fake.set(PL.session("live_other"), {
      ...session,
      id: "live_other",
      name: "real LIVE",
    });
    await fake.zadd("amoruh:live:sessions_index", {
      score: 2,
      member: "live_other",
    });
  };
  const snapshot = () =>
    JSON.stringify({
      strings: [...fake.strings],
      zsets: [...fake.zsets].map(([k, v]) => [k, [...v]]),
      lists: [...fake.lists],
      tt: [...tt.strings],
    });
  const blocked = async (pattern: RegExp) => {
    const before = snapshot();
    await assert.rejects(deleteEmptyLiveSession(id), pattern);
    assert.equal(snapshot(), before, "blocked deletion must write nothing");
  };
  await reset();
  await fake.set(PL.session(id), { ...session, status: "active" });
  await blocked(/End this LIVE/);
  await reset();
  await fake.set("amoruh:live:active_session_id", id);
  await blocked(/Active sessions/);
  for (const status of [
    "completed",
    "provisional",
    "canceled",
    "refunded",
    "returned",
  ]) {
    await reset();
    await fake.set("amoruh:sales:orphan", {
      id: "orphan",
      liveSessionId: id,
      status,
      provisional: status === "provisional" ? { state: "reserved" } : undefined,
    });
    await blocked(/SaleRecords/);
  }
  await reset();
  await fake.zadd(PL.sales(id), { score: 1, member: "missing-sale" });
  await blocked(/reservation history/);
  await reset();
  await fake.set(presentationKey("orphan"), {
    liveSessionId: id,
    outcome: "no_sale",
  });
  await blocked(/presentations/);
  await reset();
  await fake.zadd(presentationsBySessionZsetKey(id), {
    score: 1,
    member: "missing-presentation",
  });
  await blocked(/presentations/);
  await reset();
  await fake.set(PL.binding(id), { roomId: "r" });
  await blocked(/TikTok/);
  await reset();
  await tt.set("amoruh:tiktok:prod:room_session:reverse-only", {
    sessionId: id,
  });
  await blocked(/TikTok/);
  await reset();
  await tt.set(`amoruh:tiktok:preview:session_link:${id}`, { roomIds: [] });
  await blocked(/TikTok/);
  await reset();
  await fake.set("amoruh:tiktok:prod:live_commitment_room:r", {
    sessionId: id,
  });
  await blocked(/TikTok/);
  await reset();
  await fake.set(`amoruh:live:reconcile_cursor:${id}`, 0);
  await blocked(/reconciliation history/);
  await reset();
  await fake.rpush("amoruh:live:sale_audit:orphan", {
    action: "refunded",
    liveSessionId: id,
  });
  await blocked(/audit/);
  await reset();
  await fake.set(KEYS.inventoryTransactions, [
    { sessionId: id, quantityDelta: -1 },
  ]);
  await blocked(/inventory movements/);
  await reset();
  await fake.set(PL.sequence(id), 1);
  await blocked(/used auction/);
  await reset();
  await fake.set(`amoruh:live:session_order_seq:${id}`, 1);
  await blocked(/used auction/);
  // Failure to inspect the separate TikTok store must fail closed.
  await reset();
  const scan = tt.scan.bind(tt);
  tt.scan = async () => {
    throw Error("store unavailable");
  };
  await blocked(/store unavailable/);
  tt.scan = scan;
  // Inject writes after inspection but before the atomic delete.
  const originalEval = fake.eval.bind(fake);
  for (const mutation of [
    async () => {
      await fake.incr("amoruh:version");
    },
    async () => {
      await fake.zadd(presentationsBySessionZsetKey(id), {
        score: 1,
        member: "racing-no-sale",
      });
    },
    async () => {
      await fake.set(KEYS.inventoryTransactions, [{ sessionId: id }]);
    },
    async () => {
      await fake.set(PL.binding(id), { roomId: "racing-bind" });
    },
  ]) {
    await reset();
    fake.eval = async (script, keys, args) => {
      await mutation();
      return originalEval(script, keys, args);
    };
    await assert.rejects(
      deleteEmptyLiveSession(id),
      /changed during safety checks/,
    );
    assert.ok(await fake.get(PL.session(id)));
    fake.eval = originalEval;
  }
  await reset();
  const originalProducts = await fake.get("amoruh:products"),
    originalTx = await fake.get(KEYS.inventoryTransactions);
  await fake.set("amoruh:sales:unrelated", {
    id: "unrelated",
    liveSessionId: "live_other",
    status: "completed",
  });
  await tt.set("amoruh:tiktok:prod:room_session:other", {
    sessionId: "live_other",
  });
  const salesBefore = await fake.get("amoruh:sales:unrelated"),
    ttBefore = [...tt.strings];
  assert.deepEqual(await deleteEmptyLiveSession(id), { ok: true });
  assert.equal(await fake.get(PL.session(id)), null);
  assert.equal(await fake.get(PL.state(id)), null);
  assert.deepEqual(await fake.zrange("amoruh:live:sessions_index", 0, -1), [
    "live_other",
  ]);
  assert.deepEqual(await fake.get("amoruh:products"), originalProducts);
  assert.deepEqual(await fake.get(KEYS.inventoryTransactions), originalTx);
  assert.deepEqual(await fake.get("amoruh:sales:unrelated"), salesBefore);
  assert.deepEqual([...tt.strings], ttBefore);
  const beforeLate = snapshot();
  await assert.rejects(
    recordSale({
      liveSessionId: id,
      productId: "p1",
      quantity: 1,
      winningBid: 42,
      operator: "test",
      idempotencyKey: "late-sale",
    }),
    /was deleted/,
  );
  assert.equal(
    snapshot(),
    beforeLate,
    "delayed sale does not change stock or history",
  );
  await assert.rejects(
    recordNoSale({
      liveSessionId: id,
      productId: "p1",
      sku: "p1",
      operator: "test",
      idempotencyKey: "late-no-sale",
    }),
    /was deleted/,
  );
  await assert.rejects(deleteEmptyLiveSession(id), /not found/);
  // Route auth and CSRF guards run before a destructive action.
  process.env.SITE_PASSCODE = "test-only";
  process.env.AUTH_COOKIE_SECRET = "hermetic-only";
  const { computeAuthToken, AUTH_COOKIE_NAME } =
    await import("../src/lib/auth");
  const { DELETE } = await import("../src/app/api/live/session/[id]/route");
  const params = { params: Promise.resolve({ id }) };
  assert.equal(
    (
      await DELETE(
        new Request("https://amoruh.test/api/live/session/" + id, {
          method: "DELETE",
        }),
        params,
      )
    ).status,
    401,
  );
  const cookie = `${AUTH_COOKIE_NAME}=${await computeAuthToken()}`;
  assert.equal(
    (
      await DELETE(
        new Request("https://amoruh.test/api/live/session/" + id, {
          method: "DELETE",
          headers: { cookie, origin: "https://evil.test" },
        }),
        params,
      )
    ).status,
    403,
  );
  await reset();
  const result = await DELETE(
    new Request("https://amoruh.test/api/live/session/" + id, {
      method: "DELETE",
      headers: { cookie, origin: "https://amoruh.test" },
    }),
    params,
  );
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true });

  console.log(
    "LIVE cleanup: ended-empty deletion only; sales/reservations/orphan indexes, all-env TikTok links, reconciliation/audit, inventory, sequences, store failure and concurrent writes block; delayed No Sale, auth/CSRF and immediate persistence verified.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
