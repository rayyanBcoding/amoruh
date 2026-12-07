import { redis } from "../kv";
import {
  committedSales,
  PL,
  settleSale,
  inventoryAvailability,
  type Settlement,
} from "../provisional-live";
import { getSlot, getRoom } from "./order-store";
import { getSessionLink, getRoomSession, getMatch } from "./matches";
import { K, type OrderRecord } from "./records";
import { tiktokRedis } from "./store";
import type { SaleRecord } from "../sales-analytics";

interface Decision {
  state: string;
  review: string | null;
  action?: Settlement;
  order?: OrderRecord;
}
async function decision(
  sale: SaleRecord,
  roomId: string | null,
): Promise<Decision> {
  const c = sale.provisional!;
  if (c.source === "manual") return { state: sale.status, review: null };
  if (!roomId)
    return {
      state: "unresolved",
      review: "Link the correct TikTok room to this session first.",
    };
  if (c.roomId && c.roomId !== roomId)
    return {
      state: "unresolved",
      review: "Sale is bound to a different room.",
    };
  const match = await getMatch(roomId, c.sellerSku);
  if (match && match.state !== "voided" && match.productId !== sale.productId)
    return {
      state: "unresolved",
      review:
        "Existing TikTok product selection conflicts with this provisional sale.",
    };
  const slot = await getSlot(roomId, c.sellerSku);
  if (!slot)
    return {
      state: "unresolved",
      review: "No TikTok order for this room + seller_sku yet.",
    };
  if (slot.state === "CONFLICT")
    return {
      state: "conflict",
      review: "Multiple paid orders for this auction.",
    };
  const entry =
    slot.activeEntry ??
    (c.orderId
      ? slot.entries.find((e) => e.orderId === c.orderId)
      : slot.entries.length === 1
        ? slot.entries[0]
        : null);
  if (!entry)
    return {
      state: "unresolved",
      review: "Ambiguous TikTok order; select/review source data.",
    };
  const order = await tiktokRedis().get<OrderRecord>(K.order(entry.orderId));
  if (!order || order.orderType !== "AUCTION")
    return {
      state: "unresolved",
      review: "Missing or non-auction source order.",
    };
  const lines = order.lineItems.filter(
    (l) => l.roomId === roomId && l.sellerSku === c.sellerSku,
  );
  if (lines.length !== 1 || order.roomId !== roomId)
    return {
      state: "unresolved",
      review: "Ambiguous room or line-item identity.",
    };
  const line = lines[0],
    quantity = line.quantity ?? (sale.quantity === 1 ? 1 : null);
  if (quantity !== sale.quantity)
    return {
      state: "unresolved",
      review:
        "TikTok quantity differs or is missing; no stock adjustment guessed.",
    };
  const states = [order.status, line.displayStatus]
    .filter(Boolean)
    .map((s) => s!.toUpperCase());
  let action: Settlement;
  if (
    states.some((s) =>
      ["RETURNED", "RETURN_COMPLETED", "RETURN_AND_REFUND_COMPLETED"].includes(
        s,
      ),
    )
  )
    action = "returned";
  else if (
    states.some((s) =>
      ["REFUNDED", "REFUND_SUCCESS", "REFUND_COMPLETED"].includes(s),
    )
  )
    action = "refunded";
  else if (states.some((s) => s.includes("REFUND") || s.includes("RETURN")))
    return {
      state: "unresolved",
      review: "Partial/pending return or refund needs review.",
    };
  else if (
    order.paidState === "UNPAID_CANCELLED" ||
    order.paidState === "CANCELLED_AFTER_PAID"
  )
    action = "cancelled";
  else if (order.paidState === "UNPAID_OPEN")
    return {
      state: "unpaid",
      review:
        "Awaiting payment. Mark unpaid/cancelled manually only when the payment window has ended.",
    };
  else if (order.paidState === "PAID") action = "paid";
  else return { state: "unresolved", review: "Unknown payment state." };
  if (
    action === "paid" &&
    (line.currency !== "USD" ||
      line.salePrice === null ||
      Math.round(Number(line.salePrice) * quantity * 100) !==
        Math.round(sale.price * 100))
  )
    return {
      state: "unresolved",
      review:
        "TikTok currency/price differs from the winning total. Review without changing the recorded bid.",
    };
  if (
    action === "paid" &&
    ["canceled", "refunded", "returned"].includes(sale.status)
  )
    return {
      state: "paid",
      review:
        "Payment after cancellation/refund/return needs manual review; no stock recommitted.",
    };
  return { state: action, review: null, action, order };
}
export async function reconciliationRows(sessionId: string) {
  const sales = await committedSales(sessionId);
  const binding = await redis.get<{ roomId: string }>(PL.binding(sessionId));
  const rows = [];
  for (const sale of sales) {
    const d = await decision(sale, binding?.roomId ?? null);
    rows.push({
      sale,
      auctionNumber: sale.provisional!.auctionNumber,
      tiktokAuction: sale.provisional!.sellerSku,
      sourceState: d.state,
      review: d.review ?? sale.provisional!.manualReview ?? null,
      inventoryAdjustment: sale.provisional!.state,
      financials: {
        revenue: sale.price,
        cost:
          sale.landedCostAtSale === null
            ? null
            : sale.landedCostAtSale * sale.quantity,
      },
    });
  }
  const ids = [...new Set(sales.map((s) => s.productId))],
    inventory: Record<
      string,
      Awaited<ReturnType<typeof inventoryAvailability>>
    > = {};
  for (const id of ids) inventory[id] = await inventoryAvailability(id);
  return { sessionId, roomId: binding?.roomId ?? null, rows, inventory };
}
export async function reconcileSession(
  sessionId: string,
  offset = 0,
  limit = 25,
) {
  const session = await redis.get<import('../live-types').LiveSession>(PL.session(sessionId));
  if(session?.manualRecovery)return {changed:0,unresolved:0,errors:[],nextOffset:0,total:0,disabled:true};
  let binding = await redis.get<{ roomId: string }>(PL.binding(sessionId));
  // Existing explicit TikTok session links may be adopted, never a guessed latest room.
  if (!binding) {
    const linked = await getSessionLink(sessionId);
    if (linked?.roomIds.length === 1) {
      const { bindSessionRoom } = await import("../provisional-live");
      await bindSessionRoom(sessionId, linked.roomIds[0]);
      binding = await redis.get(PL.binding(sessionId));
    }
  }
  const sales = await committedSales(sessionId),
    end = Math.min(sales.length, offset + limit);
  const summary = {
    disabled: false,
    changed: 0,
    unresolved: 0,
    errors: [] as string[],
    nextOffset: end < sales.length ? end : 0,
    total: sales.length,
  };
  for (const sale of sales.slice(offset, end)) {
    try {
      const d = await decision(sale, binding?.roomId ?? null);
      if (!d.action || !d.order) {
        if (d.review) summary.unresolved++;
        continue;
      }
      // Re-read the projected source immediately before applying. With a separate
      // TikTok DB this is eventual consistency; monotonically checked versions and
      // sale CAS make replay safe. A changed source is handled by the next refresh.
      const fresh = await tiktokRedis().get<OrderRecord>(
        K.order(d.order.orderId),
      );
      if (fresh?.contentHash !== d.order.contentHash) {
        summary.unresolved++;
        continue;
      }
      const result = await settleSale(sale.id, d.action, {
        roomId: binding!.roomId,
        orderId: d.order.orderId,
        orderVersion: d.order.version,
        updateTime: d.order.updateTime,
      });
      if (result.changed) summary.changed++;
      if (result.review) summary.unresolved++;
    } catch (e) {
      summary.unresolved++;
      summary.errors.push(
        `${sale.id}: ${e instanceof Error ? e.message : "Reconciliation failed"}`,
      );
    }
  }
  return summary;
}
/** Called AFTER a successful import, not by scanning/selecting/rendering. */
export async function reconcileImportedRooms(roomIds: string[]) {
  const results = [];
  for (const roomId of [...new Set(roomIds)]) {
    try {
      const link = await getRoomSession(roomId);
      if (link && (await getRoom(roomId))) {
        const key = `amoruh:live:reconcile_cursor:${link.sessionId}`,
          cursor = (await redis.get<number>(key)) ?? 0;
        const result = await reconcileSession(link.sessionId, cursor);
        if (!result.disabled) await redis.set(key, result.nextOffset);
        results.push({ sessionId: link.sessionId, ...result });
      }
    } catch (e) {
      results.push({
        sessionId: null,
        changed: 0,
        unresolved: 1,
        errors: [e instanceof Error ? e.message : "Reconciliation deferred"],
      });
    }
  }
  return results;
}
