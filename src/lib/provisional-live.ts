import { redis, KEYS as Core } from "./kv";
import { newId, getLotsWithRemaining, KEYS as Intake } from "./intake-db";
import {
  SalesError,
  saleKeyOf,
  presentationKey,
  presentationsBySessionZsetKey,
  saleAuditKey,
  deriveSaleFinancials,
  type SaleRecord,
} from "./sales-analytics";
import type { Product } from "./types";
import type {
  LiveSession,
  LiveSessionState,
  LivePresentation,
} from "./live-types";
import type { InventoryTransaction } from "./intake-types";

export interface Allocation {
  lotId: string;
  poId: string;
  poLineId: string;
  quantity: number;
}
export interface SaleCommitment {
  engine: "v1";
  auctionNumber: number;
  sellerSku: string;
  roomId: string | null;
  state: "reserved" | "finalized" | "released" | "restocked";
  committedQuantity: number;
  allocations: Allocation[];
  source: "tiktok" | "manual";
  orderId?: string;
  orderVersion?: number;
  sourceUpdateTime?: number | null;
  lastResult?: string;
  manualReview?: string;
  restockedAt?: string;
}
export const PL = {
  session: (id: string) => `amoruh:live:session:${id}`,
  state: (id: string) => `amoruh:live:session_state:${id}`,
  sequence: (id: string) => `amoruh:live:auction_seq:${id}`,
  binding: (id: string) => `amoruh:live:reconcile_binding:${id}`,
  sales: (id: string) => `amoruh:live:committed_sales:${id}`,
  aggregate: (id: string) => `amoruh:sales:aggregate:${id}`,
};
interface Guard {
  key: string;
  value: unknown;
}
interface Write {
  key: string;
  value: unknown;
}
// All input snapshots are checked inside Redis before ANY write. This covers
// unrelated catalog/ledger changes as well as the sale and auction sequence.
// Durable idempotency markers have no expiry: reconciliation can arrive months later.
const SCRIPT = `
local existing=redis.call('GET',KEYS[1])
if existing then return existing end
local p=cjson.decode(ARGV[1])
local function equal(a,b)
 if type(a)~=type(b) then return false end
 if type(a)~='table' then return a==b end
 for k,v in pairs(a) do if not equal(v,b[k]) then return false end end
 for k,v in pairs(b) do if a[k]==nil then return false end end
 return true
end
for _,g in ipairs(p.guards) do
 local raw=redis.call('GET',KEYS[g.i])
 if g.value==cjson.null then
  if raw and raw~='null' then return 'CONFLICT' end
 else
  if not raw then return 'CONFLICT' end
  local ok,current=pcall(cjson.decode,raw)
  if not ok then error('Invalid stored JSON for '..KEYS[g.i]) end
  if not equal(current,g.value) then return 'CONFLICT' end
 end
end
for _,w in ipairs(p.writes) do redis.call('SET',KEYS[w.i],w.value) end
for _,z in ipairs(p.zadds) do redis.call('ZADD',KEYS[z.i],z.score,z.member) end
if p.audit and p.audit~=cjson.null then
 redis.call('RPUSH',KEYS[p.audit.i],p.audit.value)
 redis.call('LTRIM',KEYS[p.audit.i],-200,-1)
end
if p.release and p.release~=cjson.null then redis.call('ZREM',KEYS[p.release.i],p.release.member) end
redis.call('INCR',KEYS[p.version])
redis.call('SET',KEYS[1],p.marker)
return p.marker
`;
async function commit(
  idem: string,
  marker: string,
  guards: Guard[],
  writes: Write[],
  zadds: { key: string; score: number; member: string }[] = [],
  audit?: { saleId: string; value: unknown },
  release?: string,
) {
  const keys = [`amoruh:live:provisional_idem:${idem}`];
  const index = (key: string) => {
    let i = keys.indexOf(key);
    if (i < 0) {
      i = keys.length;
      keys.push(key);
    }
    return i + 1;
  };
  const payload = {
    marker,
    guards: guards.map((g) => ({ i: index(g.key), value: g.value ?? null })),
    writes: writes.map((w) => ({
      i: index(w.key),
      value: JSON.stringify(w.value),
    })),
    zadds: zadds.map((z) => ({
      ...z,
      score: String(z.score),
      i: index(z.key),
    })),
    audit: audit
      ? {
          i: index(saleAuditKey(audit.saleId)),
          value: JSON.stringify(audit.value),
        }
      : null,
    version: index(Core.version),
    release: release
      ? { i: index("amoruh:live:reserved_sales"), member: release }
      : null,
  };
  return redis.eval<string[], string>(SCRIPT, keys, [JSON.stringify(payload)]);
}
const markerKey = (key: string) => `amoruh:live:provisional_idem:${key}`;
export async function currentAuctionNumber(sessionId: string) {
  return Number((await redis.get(PL.sequence(sessionId))) ?? 0) + 1;
}
export async function committedSales(sessionId: string): Promise<SaleRecord[]> {
  const ids = await redis.zrange<string[]>(PL.sales(sessionId), 0, -1);
  const out: SaleRecord[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const rows = await redis.mget<(SaleRecord | null)[]>(
      ...ids.slice(i, i + 100).map(saleKeyOf),
    );
    out.push(...rows.filter((s): s is SaleRecord => !!s));
  }
  return out;
}
/** Product.inventory and lot remaining mean AVAILABLE. Physical on-hand is
 * available + reserved; paid finalization changes neither available value. */
export async function reservedSales(): Promise<SaleRecord[]> {
  const ids = await redis.zrange<string[]>("amoruh:live:reserved_sales", 0, -1);
  const sales: SaleRecord[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const rows = await redis.mget<(SaleRecord | null)[]>(
      ...ids.slice(i, i + 100).map(saleKeyOf),
    );
    sales.push(
      ...rows.filter(
        (s): s is SaleRecord => !!s && s.provisional?.state === "reserved",
      ),
    );
  }
  return sales;
}
export async function inventoryAvailability(productId: string) {
  const reserved = (await reservedSales())
    .filter((s) => s.productId === productId)
    .reduce((n, s) => n + s.provisional!.committedQuantity, 0);
  const products = (await redis.get<Product[]>(Core.products)) ?? [];
  const available = products.find((p) => p.id === productId)?.inventory ?? 0;
  return { available, reserved, onHand: available + reserved };
}
export interface StageResolution {
  sessionId: string;
  productId: string;
  operator: string;
  idempotencyKey: string;
  expectedAuctionNumber?: number;
  quantity?: number;
  winningBid?: number;
  allowOversell?: boolean;
  noSale?: boolean;
}
export async function resolveAuction(input: StageResolution) {
  const old = await redis.get<string>(markerKey(input.idempotencyKey));
  if (old) {
    const sale = await redis.get<SaleRecord>(saleKeyOf(old));
    const pres = await redis.get<LivePresentation>(presentationKey(old));
    return {
      saleId: sale?.id,
      presentationId: sale?.presentationId ?? pres?.id ?? old,
      liveOrderNumber: sale?.liveOrderNumber ?? pres?.auctionNumber ?? null,
    };
  }
  if (!input.idempotencyKey || input.idempotencyKey.length > 200)
    throw new SalesError("A valid idempotency key is required.");
  if (
    !input.noSale &&
    (!Number.isInteger(input.quantity) ||
      input.quantity! <= 0 ||
      !Number.isFinite(input.winningBid) ||
      input.winningBid! < 0)
  )
    throw new SalesError(
      "Enter a positive whole quantity and a non-negative winning total.",
    );
  for (let attempt = 0; attempt < 4; attempt++) {
    const [session, state, seq, products, transactions, binding] =
      await Promise.all([
        redis.get<LiveSession>(PL.session(input.sessionId)),
        redis.get<LiveSessionState>(PL.state(input.sessionId)),
        redis.get<number>(PL.sequence(input.sessionId)),
        redis.get<Product[]>(Core.products),
        redis.get<InventoryTransaction[]>(Intake.inventoryTransactions),
        redis.get<{ roomId: string }>(PL.binding(input.sessionId)),
      ]);
    if (!session?.saleWorkflow || session.status !== "active")
      throw new SalesError(
        "This session does not accept provisional workflow actions.",
        409,
      );
    const auction = Number(seq ?? 0) + 1;
    if (input.expectedAuctionNumber !== auction)
      throw new SalesError(
        "Auction changed. Refresh before recording again.",
        409,
        "auction_changed",
      );
    if (state?.currentProductId !== input.productId)
      throw new SalesError(
        "The staged product changed. Rescan or reload it before recording.",
        409,
        "product_changed",
      );
    const p = products?.find((p) => p.id === input.productId);
    if (!p) throw new SalesError("Product not found.", 404);
    const timestamp = new Date().toISOString(),
      presentationId = newId("pres"),
      saleId = newId("sale");
    const guards: Guard[] = [
      { key: PL.session(session.id), value: session },
      { key: PL.state(session.id), value: state },
      { key: PL.sequence(session.id), value: seq },
      { key: Core.products, value: products },
      { key: Intake.inventoryTransactions, value: transactions },
      { key: PL.binding(session.id), value: binding },
    ];
    const pres: LivePresentation = {
      id: presentationId,
      liveSessionId: session.id,
      productId: p.id,
      sku: p.sku,
      outcome: input.noSale ? "no_sale" : "sold",
      quantity: input.noSale ? 0 : input.quantity!,
      saleId: input.noSale ? null : saleId,
      timestamp,
      operator: input.operator,
      auctionNumber: auction,
    };
    const writes: Write[] = [
      { key: PL.sequence(session.id), value: auction },
      { key: presentationKey(presentationId), value: pres },
    ];
    const zadds = [
      {
        key: presentationsBySessionZsetKey(session.id),
        score: Date.now(),
        member: presentationId,
      },
    ];
    let audit: { saleId: string; value: unknown } | undefined;
    if (!input.noSale) {
      const quantity = input.quantity!,
        price = input.winningBid!,
        committed = Math.min(quantity, Math.max(0, p.inventory));
      if (committed < quantity && !input.allowOversell)
        throw new SalesError(
          `Inventory shows ${p.inventory}, so it cannot reserve ${quantity}.`,
          409,
          "insufficient_stock",
        );
      const lots = await getLotsWithRemaining(p.id);
      let left = committed,
        totalCost = 0;
      const allocations: Allocation[] = [];
      for (const lot of lots) {
        const take = Math.min(left, Math.max(0, lot.remaining));
        if (take) {
          allocations.push({
            lotId: lot.id,
            poId: lot.poId,
            poLineId: lot.poLineId,
            quantity: take,
          });
          totalCost += take * lot.cost.landed;
          left -= take;
        }
        if (!left) break;
      }
      if (left && p.cost > 0) totalCost += left * p.cost;
      const cost =
        committed < quantity || (left > 0 && !(p.cost > 0))
          ? null
          : Math.round((totalCost / quantity) * 10000) / 10000;
      const manual = session.saleWorkflow === "manual";
      const sale: SaleRecord = {
        id: saleId,
        productId: p.id,
        sku: p.sku,
        price,
        quantity,
        soldAt: timestamp,
        status: manual ? "completed" : "provisional",
        lotId: allocations[0]?.lotId ?? null,
        landedCostAtSale: cost,
        liveSessionId: session.id,
        presentationId,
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
          auctionNumber: auction,
          sellerSku: String(auction),
          roomId: binding?.roomId ?? null,
          state: manual ? "finalized" : "reserved",
          committedQuantity: committed,
          allocations,
          source: manual ? "manual" : "tiktok",
        },
      };
      writes.push(
        {
          key: Core.products,
          value: products!.map((x) =>
            x.id === p.id ? { ...x, inventory: x.inventory - committed } : x,
          ),
        },
        { key: saleKeyOf(saleId), value: sale },
      );
      if (allocations.length)
        writes.push({
          key: Intake.inventoryTransactions,
          value: [
            ...(transactions ?? []),
            ...allocations.map((a) => ({
              id: newId("txn"),
              productId: p.id,
              poId: a.poId,
              poLineId: a.poLineId,
              lotId: a.lotId,
              quantityDelta: -a.quantity,
              reason: manual ? "sale" : "sale_reservation",
              saleId,
              receivingEventId: null,
              operator: input.operator,
              timestamp,
            })),
          ],
        });
      // Bump productVersion atomically with catalog changes for legacy CAS writers.
      const pv = await redis.get<number>(Core.productVersion(p.id));
      guards.push({ key: Core.productVersion(p.id), value: pv });
      writes.push({
        key: Core.productVersion(p.id),
        value: Number(pv ?? 0) + 1,
      });
      if (manual) {
        const agg = await redis.get<Aggregate>(PL.aggregate(p.id));
        guards.push({ key: PL.aggregate(p.id), value: agg });
        writes.push({
          key: PL.aggregate(p.id),
          value: addAggregate(agg, sale, 1),
        });
      }
      zadds.push(
        { key: PL.sales(session.id), score: auction, member: saleId },
        ...(manual
          ? []
          : [
              {
                key: "amoruh:live:reserved_sales",
                score: Date.now(),
                member: saleId,
              },
            ]),
        {
          key: `amoruh:sales:by_product:${p.id}`,
          score: Date.now(),
          member: saleId,
        },
        { key: "amoruh:sales:all", score: Date.now(), member: saleId },
      );
      audit = {
        saleId,
        value: {
          id: newId("aud"),
          saleId,
          liveOrderNumber: auction,
          action: manual ? "created" : "reserved",
          at: timestamp,
          operator: input.operator,
          before: null,
          after: {
            status: sale.status,
            productId: p.id,
            quantity,
            price,
            reservation: sale.provisional,
          },
        },
      };
    }
    const marker = input.noSale ? presentationId : saleId;
    const result = await commit(
      input.idempotencyKey,
      marker,
      guards,
      writes,
      zadds,
      audit,
    );
    if (result === "CONFLICT") continue;
    const sale = await redis.get<SaleRecord>(saleKeyOf(result));
    const savedPres = await redis.get<LivePresentation>(
      presentationKey(result),
    );
    return {
      saleId: sale?.id,
      presentationId: sale?.presentationId ?? savedPres?.id ?? presentationId,
      liveOrderNumber:
        sale?.liveOrderNumber ?? savedPres?.auctionNumber ?? auction,
    };
  }
  throw new SalesError("Catalog or auction changed; retry safely.", 409);
}
interface Aggregate {
  completedSaleCount: number;
  completedUnitsSold?: number;
  completedSalesRevenue: number;
}
function addAggregate(
  previous: Aggregate | null,
  sale: SaleRecord,
  direction: 1 | -1,
): Aggregate {
  const p = previous ?? {
    completedSaleCount: 0,
    completedUnitsSold: 0,
    completedSalesRevenue: 0,
  };
  return {
    completedSaleCount: p.completedSaleCount + direction,
    completedUnitsSold:
      (p.completedUnitsSold ?? p.completedSaleCount) +
      direction * sale.quantity,
    completedSalesRevenue:
      Math.round((p.completedSalesRevenue + direction * sale.price) * 100) /
      100,
  };
}
export type Settlement =
  "paid" | "cancelled" | "refunded" | "returned" | "restock";
export interface SettlementEvidence {
  roomId?: string;
  orderId?: string;
  orderVersion?: number;
  updateTime?: number | null;
  manual?: boolean;
  reason?: string;
}
/** Payment/stock transition is atomic and allowed after session end. No new sale
 * is ever created by reconciliation. A paid event never decrements stock again. */
export async function settleSale(
  saleId: string,
  action: Settlement,
  evidence: SettlementEvidence,
  operator = "TikTok reconciliation",
) {
  if (evidence.manual && !evidence.reason?.trim())
    throw new SalesError("A manual correction reason is required.");
  for (let attempt = 0; attempt < 4; attempt++) {
    const sale = await redis.get<SaleRecord>(saleKeyOf(saleId));
    if (!sale?.provisional)
      throw new SalesError("Only new-workflow sales can be reconciled.", 409);
    const session = sale.liveSessionId ? await redis.get<LiveSession>(PL.session(sale.liveSessionId)) : null;
    if (session?.manualRecovery || sale.manualRecoveryId) throw new SalesError("This session uses dedicated manual recovery corrections; TikTok settlement is disabled.",409);
    const c = sale.provisional;
    if (c.source === "manual" && !evidence.manual)
      return {
        sale,
        changed: false,
        review: "Manual workflow orders are not automatically reconciled.",
      };
    if (!evidence.manual && c.orderId && c.orderId !== evidence.orderId)
      return {
        sale,
        changed: false,
        review: "Different TikTok order already claimed this sale.",
      };
    if (
      !evidence.manual &&
      evidence.orderVersion !== undefined &&
      (c.orderVersion ?? 0) > evidence.orderVersion
    )
      return {
        sale,
        changed: false,
        review: "Older source observation ignored.",
      };
    if (
      !evidence.manual &&
      c.sourceUpdateTime &&
      evidence.updateTime &&
      evidence.updateTime < c.sourceUpdateTime
    )
      return { sale, changed: false, review: "Older source update ignored." };
    if (
      action === "paid" &&
      ["canceled", "refunded", "returned"].includes(sale.status)
    )
      return {
        sale,
        changed: false,
        review:
          "Payment after cancellation/refund/return needs manual review; no stock recommitted.",
      };
    if (action === "paid" && sale.status === "completed")
      return { sale, changed: false };
    if (action === "cancelled" && sale.status === "canceled")
      return { sale, changed: false };
    if (action === "refunded" && ["refunded", "returned"].includes(sale.status))
      return { sale, changed: false };
    if (action === "returned" && sale.status === "returned")
      return { sale, changed: false };
    if (action === "restock" && c.state === "restocked")
      return { sale, changed: false };
    if (
      action === "restock" &&
      (!evidence.manual ||
        sale.status !== "returned" ||
        c.state !== "finalized")
    )
      throw new SalesError(
        "Only an explicitly confirmed restockable return can restore finalized stock.",
        409,
      );
    if (
      action === "cancelled" &&
      ["refunded", "returned"].includes(sale.status)
    )
      return {
        sale,
        changed: false,
        review: "Terminal return/refund cannot be replaced by cancellation.",
      };
    const timestamp = new Date().toISOString();
    const next: SaleRecord = {
      ...sale,
      status:
        action === "paid"
          ? "completed"
          : action === "cancelled"
            ? "canceled"
            : action === "restock"
              ? sale.status
              : action,
      saleVersion: (sale.saleVersion ?? 0) + 1,
      provisional: {
        ...c,
        roomId: evidence.roomId ?? c.roomId,
        orderId: evidence.orderId ?? c.orderId,
        orderVersion: evidence.orderVersion ?? c.orderVersion,
        sourceUpdateTime: evidence.updateTime ?? c.sourceUpdateTime,
        lastResult: action,
      },
    };
    if (action === "paid") next.provisional!.state = "finalized";
    if (action === "refunded" || action === "returned")
      next.provisional!.state = c.state === "reserved" ? "finalized" : c.state;
    if (action === "cancelled") {
      next.canceledAt = timestamp;
      next.canceledBy = operator;
    }
    const guards: Guard[] = [{ key: saleKeyOf(sale.id), value: sale }, ...(session ? [{key:PL.session(session.id),value:session}] : [])];
    const writes: Write[] = [];
    if (!evidence.manual && evidence.roomId) {
      const binding = await redis.get<{ roomId: string }>(
        PL.binding(sale.liveSessionId!),
      );
      if (binding?.roomId !== evidence.roomId)
        throw new SalesError(
          "Room binding changed; review before applying.",
          409,
        );
      guards.push({ key: PL.binding(sale.liveSessionId!), value: binding });
      const { tiktokKey } = await import("./tiktok/config");
      const claimKey = tiktokKey(`sale_claim:${evidence.orderId}`),
        claim = await redis.get<{ saleId: string }>(claimKey);
      if (claim && claim.saleId !== sale.id)
        return {
          sale,
          changed: false,
          review: "TikTok order already claimed by another AMORUH sale.",
        };
      guards.push({ key: claimKey, value: claim });
      writes.push({ key: claimKey, value: { saleId: sale.id } });
    }
    const release =
      (action === "cancelled" && c.state === "reserved") ||
      action === "restock";
    if (action === "cancelled" && c.state === "finalized")
      next.provisional!.manualReview =
        "Paid cancellation: verify physical stock before any restock.";
    if (release) {
      const [products, tx, pv] = await Promise.all([
        redis.get<Product[]>(Core.products),
        redis.get<InventoryTransaction[]>(Intake.inventoryTransactions),
        redis.get<number>(Core.productVersion(sale.productId)),
      ]);
      const product = products?.find((p) => p.id === sale.productId);
      if (!product)
        throw new SalesError(
          "Product missing; stock release requires review.",
          409,
        );
      guards.push(
        { key: Core.products, value: products },
        { key: Intake.inventoryTransactions, value: tx },
        { key: Core.productVersion(sale.productId), value: pv },
      );
      writes.push(
        {
          key: Core.products,
          value: products!.map((p) =>
            p.id === product.id
              ? { ...p, inventory: p.inventory + c.committedQuantity }
              : p,
          ),
        },
        { key: Core.productVersion(product.id), value: Number(pv ?? 0) + 1 },
      );
      if (c.allocations.length)
        writes.push({
          key: Intake.inventoryTransactions,
          value: [
            ...(tx ?? []),
            ...c.allocations.map((a) => ({
              id: newId("txn"),
              productId: product.id,
              poId: a.poId,
              poLineId: a.poLineId,
              lotId: a.lotId,
              quantityDelta: a.quantity,
              reason:
                action === "restock" ? "sale_reversal" : "reservation_release",
              saleId: sale.id,
              receivingEventId: null,
              operator,
              timestamp,
            })),
          ],
        });
      next.provisional!.state = action === "restock" ? "restocked" : "released";
      if (action === "restock") next.provisional!.restockedAt = timestamp;
    }
    const wasConfirmed = sale.status === "completed",
      nowConfirmed = next.status === "completed";
    if (wasConfirmed !== nowConfirmed) {
      const agg = await redis.get<Aggregate>(PL.aggregate(sale.productId));
      guards.push({ key: PL.aggregate(sale.productId), value: agg });
      writes.push({
        key: PL.aggregate(sale.productId),
        value: addAggregate(agg, sale, nowConfirmed ? 1 : -1),
      });
    }
    writes.push({ key: saleKeyOf(sale.id), value: next });
    const idem = `settle:${sale.id}:${sale.saleVersion ?? 0}:${action}:${evidence.orderVersion ?? "manual"}`;
    const result = await commit(
      idem,
      sale.id,
      guards,
      writes,
      [],
      {
        saleId: sale.id,
        value: {
          id: newId("aud"),
          saleId: sale.id,
          liveOrderNumber: sale.liveOrderNumber ?? null,
          action,
          at: timestamp,
          operator,
          before: { status: sale.status, reservation: c.state },
          after: {
            status: next.status,
            reservation: next.provisional!.state,
            reason: evidence.reason ?? null,
            orderId: evidence.orderId ?? null,
          },
        },
      },
      next.provisional!.state !== "reserved" ? sale.id : undefined,
    );
    if (result === "CONFLICT") continue;
    return {
      sale: (await redis.get<SaleRecord>(saleKeyOf(sale.id))) ?? next,
      changed: true,
      review: next.provisional?.manualReview,
    };
  }
  throw new SalesError("Sale changed; retry reconciliation.", 409);
}
export async function bindSessionRoom(sessionId: string, roomId: string) {
  const { getRoom } = await import("./tiktok/order-store");
  const { getRoomSession, linkRoomToSession } =
    await import("./tiktok/matches");
  const { tiktokKey } = await import("./tiktok/config");
  if (!(await getRoom(roomId)))
    throw new SalesError("Import this TikTok room first.", 409);
  const session = await redis.get<LiveSession>(PL.session(sessionId));
  if (session?.manualRecovery) throw new SalesError("TikTok binding is disabled for this recovered manual session.",409);
  if (!session?.saleWorkflow)
    throw new SalesError(
      "Historical sessions cannot be automatically backfilled.",
      409,
    );
  const existing = await redis.get<import("./live-room-unlink").RoomBinding>(
    PL.binding(sessionId),
  );
  if (existing?.unlink?.phase === "blocked")
    throw new SalesError("Room unlink cleanup is pending. Resume it before relinking.", 409);
  if (existing?.roomId && existing.roomId !== roomId)
    throw new SalesError(
      "Session already bound to another room. Do not merge auction sequences.",
      409,
    );
  const roomSession = await getRoomSession(roomId);
  if (roomSession && roomSession.sessionId !== sessionId)
    throw new SalesError("Room already linked to another session.", 409);
  const ownerKey = tiktokKey(`live_commitment_room:${roomId}`),
    owner = await redis.get<{ sessionId: string }>(ownerKey);
  if (owner && owner.sessionId !== sessionId)
    throw new SalesError("Room already claimed by another session.", 409);
  const result = await commit(
    `bind:${sessionId}:${roomId}${existing?.unlink ? ":after_unlink:" + existing.unlink.id : ""}`,
    sessionId,
    [
      { key: PL.session(sessionId), value: session },
      { key: PL.binding(sessionId), value: existing },
      { key: ownerKey, value: owner },
    ],
    [
      { key: PL.binding(sessionId), value: { roomId } },
      { key: ownerKey, value: { sessionId } },
    ],
  );
  if (result === "CONFLICT")
    throw new SalesError("Room binding changed; refresh.", 409);
  const latest = await redis.get<{ roomId: string | null }>(PL.binding(sessionId));
  if (latest?.roomId !== roomId)
    throw new SalesError("Room binding changed before linking; refresh.", 409);
  await linkRoomToSession(sessionId, roomId);
  return { roomId };
}
export function provisionalTotals(sales: SaleRecord[]) {
  const pending = sales.filter((s) => s.status === "provisional");
  let profit = 0,
    hasCost = false;
  for (const sale of pending) {
    const f = deriveSaleFinancials(sale);
    if (f.profit !== null) {
      profit += f.profit;
      hasCost = true;
    }
  }
  return {
    provisionalRevenue: pending.reduce((sum, s) => sum + s.price, 0),
    provisionalCostOfGoods: pending.reduce(
      (sum, s) => sum + (deriveSaleFinancials(s).totalCost ?? 0),
      0,
    ),
    provisionalGrossProfit: hasCost ? profit : null,
    provisionalUnits: pending.reduce((sum, s) => sum + s.quantity, 0),
    provisionalOrders: pending.length,
    provisionalOrdersMissingCost: pending.filter(s => deriveSaleFinancials(s).totalCost === null).length,
  };
}
