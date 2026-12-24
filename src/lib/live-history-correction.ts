import { createHash } from "node:crypto";
import { redis, KEYS } from "./kv";
import { PL } from "./provisional-live";
import type { Allocation } from "./provisional-live";
import { REAL_ACTIVE_KEY } from "./live-mode-guard";
import { KEYS as Intake, getLotsWithRemaining, newId } from "./intake-db";
import {
  SalesError,
  saleKeyOf,
  saleAuditKey,
  presentationKey,
  type SaleRecord,
} from "./sales-analytics";
import type { LiveSession, LivePresentation } from "./live-types";
import type { Product } from "./types";
import type { InventoryTransaction } from "./intake-types";
import {
  commit,
  checkCommitment,
  checkLotIdentity,
  adjustAggregate,
  type Guard,
  type Write,
} from "./live-manual-recovery";
const NAMESPACE = "amoruh:live:history_correction_idem";
const hash = (input: unknown) =>
  createHash("sha256").update(JSON.stringify(input)).digest("hex");

/** Separate capability: never unlock generic cancel/restore or quantity edits. */
export function canCorrectHistorySale(
  session: LiveSession | null,
  sale: SaleRecord,
): boolean {
  return (
    !!session &&
    (session.status === "active" || session.status === "ended") &&
    !session.manualRecovery &&
    !sale.manualRecoveryId &&
    sale.liveSessionId === session.id &&
    Number.isSafeInteger(sale.quantity) &&
    sale.quantity > 0 &&
    Number.isSafeInteger(sale.saleVersion ?? 0) &&
    (sale.saleVersion ?? 0) >= 0 &&
    ((sale.status === "completed" &&
      (!sale.provisional ||
        (sale.provisional.engine === "v1" &&
          sale.provisional.state === "finalized"))) ||
      (sale.status === "provisional" &&
        session.saleWorkflow === "provisional" &&
        sale.provisional?.source === "tiktok" &&
        sale.provisional?.engine === "v1" &&
        sale.provisional.state === "reserved"))
  );
}

function legacyCommitment(
  sale: SaleRecord,
  transactions: InventoryTransaction[],
): SaleRecord {
  const committedQuantity = sale.quantity - (sale.oversoldQuantity ?? 0);
  const held = new Map<string, Allocation>();
  for (const tx of transactions.filter((tx) => tx.saleId === sale.id)) {
    if (!Number.isSafeInteger(tx.quantityDelta))
      throw new SalesError("Invalid legacy ledger quantity.", 409);
    const key = `${tx.productId}|${tx.lotId}`;
    const previous = held.get(key);
    held.set(key, {
      lotId: tx.lotId,
      poId: tx.poId!,
      poLineId: tx.poLineId!,
      quantity: (previous?.quantity ?? 0) - tx.quantityDelta,
    });
  }
  const allocations = [...held.values()].filter((a) => a.quantity !== 0);
  // checkCommitment below verifies product identity, quantity and net ledger.
  return {
    ...sale,
    provisional: {
      engine: "v1",
      source: "manual",
      state: "finalized",
      auctionNumber: sale.liveOrderNumber ?? 0,
      sellerSku: String(sale.liveOrderNumber ?? ""),
      roomId: null,
      committedQuantity,
      allocations,
    },
  };
}

export interface HistoryCorrection {
  sessionId: string;
  saleId: string;
  expectedVersion: number;
  newProductId?: string;
  newPrice?: number;
  operator: string;
  reason: string;
  idempotencyKey: string;
  stockCorrectionConfirmed?: boolean;
}
export async function correctHistorySale(input: HistoryCorrection) {
  if (
    typeof input.reason !== "string" ||
    !input.reason.trim() ||
    input.reason.length > 1000 ||
    typeof input.operator !== "string" ||
    !input.operator.trim() ||
    input.operator.length > 100
  )
    throw new SalesError("Enter operator and correction reason.");
  if (
    typeof input.idempotencyKey !== "string" ||
    !/^[A-Za-z0-9_-]{8,180}$/.test(input.idempotencyKey)
  )
    throw new SalesError("A valid idempotency key is required.");
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)
    throw new SalesError("Sale version required. Refresh this order.");
  if (
    input.newPrice !== undefined &&
    (!Number.isFinite(input.newPrice) ||
      !Number.isSafeInteger(Math.round(input.newPrice * 100)) ||
      input.newPrice < 0 ||
      Math.abs(Math.round(input.newPrice * 100) - input.newPrice * 100) > 1e-8)
  )
    throw new SalesError(
      "Enter a non-negative price with at most two decimals.",
    );
  const fingerprint = hash(input);
  const markerKey = `${NAMESPACE}:${input.idempotencyKey}`;
  const replay = await redis.get<{ fingerprint: string }>(markerKey);
  if (replay) {
    if (replay.fingerprint !== fingerprint)
      throw new SalesError(
        "Request key was already used for a different correction.",
        409,
      );
    return { replayed: true };
  }
  if (
    typeof input.sessionId !== "string" ||
    !input.sessionId ||
    typeof input.saleId !== "string" ||
    !input.saleId
  )
    throw new SalesError("Session and sale IDs required.");
  const [session, sale, active] = await Promise.all([
    redis.get<LiveSession>(PL.session(input.sessionId)),
    redis.get<SaleRecord>(saleKeyOf(input.saleId)),
    redis.get<string>(REAL_ACTIVE_KEY),
  ]);
  if (
    !sale ||
    session?.id !== input.sessionId ||
    !canCorrectHistorySale(session, sale)
  )
    throw new SalesError(
      "Only current confirmed sales or reserved provisional sales in a real LIVE may be corrected. Cancelled/refunded/returned records require review.",
      409,
    );
  if (session!.status === "active" && active !== session!.id)
    throw new SalesError(
      "Active session changed. Refresh before correcting.",
      409,
    );
  if (
    sale.status === "provisional" &&
    (await redis.zscore("amoruh:live:reserved_sales", sale.id)) === null
  )
    throw new SalesError(
      "Active reservation index is missing; review before correction.",
      409,
    );
  if ((sale.saleVersion ?? 0) !== input.expectedVersion)
    throw new SalesError("Sale changed. Reload it before correcting.", 409);
  const [products, transactions] = await Promise.all([
    redis.get<Product[]>(KEYS.products),
    redis.get<InventoryTransaction[]>(Intake.inventoryTransactions),
  ]);
  if (!Array.isArray(products) || !Array.isArray(transactions))
    throw new SalesError("Catalog or inventory ledger missing.", 409);
  // Legacy sales have no reservation object. Derive their actual held FIFO
  // allocations from the append-only ledger, excluding any oversold units.
  const productChanged =
    input.newProductId !== undefined && input.newProductId !== sale.productId;
  const heldSale =
    sale.provisional || !productChanged
      ? sale
      : legacyCommitment(sale, transactions);
  if (
    (input.newPrice === undefined || input.newPrice === sale.price) &&
    !productChanged
  )
    throw new SalesError("Change a price or product before saving.");
  if (productChanged) {
    if (
      !Array.isArray(heldSale.provisional?.allocations) ||
      transactions.some(
        (t) => t.saleId === sale.id && !Number.isSafeInteger(t.quantityDelta),
      )
    )
      throw new SalesError(
        "Invalid commitment ledger; review before correction.",
        409,
      );
    checkCommitment(heldSale, transactions);
  }
  const oldProduct = products.find((p) => p.id === sale.productId);
  if (!oldProduct) throw new SalesError("Original product missing.", 409);
  const replacement = productChanged
    ? products.find((p) => p.id === input.newProductId)
    : oldProduct;
  if (!replacement || (productChanged && replacement.status === "archived"))
    throw new SalesError("Replacement product not found or archived.", 404);
  if (
    [oldProduct, replacement].some(
      (p) => !Number.isSafeInteger(p.inventory) || p.inventory < 0,
    )
  )
    throw new SalesError(
      "Invalid available stock; review inventory before correcting.",
      409,
    );
  if (
    !Number.isFinite(sale.price) ||
    sale.price < 0 ||
    (sale.saleVersion ?? 0) >= Number.MAX_SAFE_INTEGER
  )
    throw new SalesError("Invalid sale price/version; review required.", 409);
  const at = new Date().toISOString(),
    next: SaleRecord = {
      ...sale,
      ...(sale.provisional ? { provisional: { ...sale.provisional } } : {}),
      saleVersion: (sale.saleVersion ?? 0) + 1,
    };
  const guards: Guard[] = [
    { key: PL.session(session!.id), value: session },
    { key: REAL_ACTIVE_KEY, value: active },
    { key: saleKeyOf(sale.id), value: sale },
    { key: KEYS.products, value: products },
    { key: Intake.inventoryTransactions, value: transactions },
  ];
  const originalLots = await redis.get(Intake.lots(sale.productId));
  if (productChanged) checkLotIdentity(heldSale, originalLots);
  guards.push({ key: Intake.lots(sale.productId), value: originalLots });
  const writes: Write[] = [],
    zops: {
      key: string;
      op: "ZREM" | "ZADD";
      member: string;
      score?: number;
    }[] = [],
    newTx: InventoryTransaction[] = [];
  let nextProducts = products;
  const stockChange = productChanged;
  if (stockChange && input.stockCorrectionConfirmed !== true)
    throw new SalesError(
      "Explicit confirmation that the original committed stock can be restored is required.",
    );
  if (stockChange) {
    if (
      !Number.isSafeInteger(
        oldProduct.inventory + heldSale.provisional!.committedQuantity,
      )
    )
      throw new SalesError("Stock quantity overflow.", 409);
    nextProducts = products.map((p) =>
      p.id === oldProduct.id
        ? {
            ...p,
            inventory: p.inventory + heldSale.provisional!.committedQuantity,
          }
        : p,
    );
    for (const a of heldSale.provisional!.allocations)
      newTx.push({
        id: newId("txn"),
        productId: sale.productId,
        poId: a.poId,
        poLineId: a.poLineId,
        lotId: a.lotId,
        quantityDelta: a.quantity,
        reason:
          sale.status === "provisional"
            ? "reservation_release"
            : "sale_reversal",
        saleId: sale.id,
        receivingEventId: null,
        operator: input.operator,
        timestamp: at,
      });
  }
  {
    if (input.newPrice !== undefined && input.newPrice !== sale.price) {
      next.price = input.newPrice;
      next.originalPrice = sale.originalPrice ?? sale.price;
      next.correctedAt = at;
      next.correctedBy = input.operator;
    }
    if (productChanged) {
      if (replacement.inventory < sale.quantity)
        throw new SalesError(
          "Not enough available stock of the replacement product. No changes made.",
          409,
        );
      let remaining = sale.quantity,
        cost = 0;
      const allocations: Allocation[] = [];
      const rawLots = await redis.get(Intake.lots(replacement.id)),
        pos = await redis.get(Intake.pos);
      guards.push(
        { key: Intake.lots(replacement.id), value: rawLots },
        { key: Intake.pos, value: pos },
      );
      const lots = await getLotsWithRemaining(replacement.id);
      for (const lot of lots) {
        if (
          lot.productId !== replacement.id ||
          !lot.id ||
          !lot.poId ||
          !lot.poLineId
        )
          throw new SalesError(
            "Replacement FIFO lot identity is invalid.",
            409,
          );
        if (!Number.isSafeInteger(lot.remaining) || lot.remaining < 0)
          throw new SalesError("Invalid replacement FIFO balance.", 409);
        if (!Number.isFinite(lot.cost.landed) || lot.cost.landed < 0)
          throw new SalesError(
            "Invalid replacement FIFO cost; no correction applied.",
            409,
          );
        const take = Math.min(remaining, Math.max(0, lot.remaining));
        if (take) {
          allocations.push({
            lotId: lot.id,
            poId: lot.poId,
            poLineId: lot.poLineId,
            quantity: take,
          });
          cost += take * lot.cost.landed;
          remaining -= take;
        }
        if (!remaining) break;
      }
      if (lots.length && remaining)
        throw new SalesError(
          "Replacement FIFO lots do not cover the quantity. Review stock before correcting.",
          409,
        );
      if (remaining && replacement.cost > 0)
        cost += remaining * replacement.cost;
      if (!Number.isFinite(cost) || cost < 0)
        throw new SalesError(
          "Invalid replacement cost basis; no correction applied.",
          409,
        );
      next.correctedAt = at;
      next.correctedBy = input.operator;
      next.productId = replacement.id;
      next.sku = replacement.sku;
      next.lotId = allocations[0]?.lotId ?? null;
      next.landedCostAtSale =
        remaining && !(replacement.cost > 0)
          ? null
          : Math.round((cost / sale.quantity) * 10000) / 10000;
      next.oversoldQuantity = null;
      if (sale.provisional)
        next.provisional = {
          ...next.provisional!,
          state: sale.provisional!.state,
          committedQuantity: sale.quantity,
          allocations,
          lastResult: "history_product_changed",
          ...(sale.provisional!.source === "tiktok"
            ? {
                manualReview:
                  "Product corrected in LIVE History; verify the TikTok product binding before settlement.",
              }
            : {}),
        };
      nextProducts = nextProducts.map((p) =>
        p.id === replacement.id
          ? { ...p, inventory: p.inventory - sale.quantity }
          : p,
      );
      for (const a of allocations)
        newTx.push({
          id: newId("txn"),
          productId: replacement.id,
          poId: a.poId,
          poLineId: a.poLineId,
          lotId: a.lotId,
          quantityDelta: -a.quantity,
          reason: sale.status === "provisional" ? "sale_reservation" : "sale",
          saleId: sale.id,
          receivingEventId: null,
          operator: input.operator,
          timestamp: at,
        });
      zops.push(
        {
          key: `amoruh:sales:by_product:${sale.productId}`,
          op: "ZREM",
          member: sale.id,
        },
        {
          key: `amoruh:sales:by_product:${replacement.id}`,
          op: "ZADD",
          member: sale.id,
          score: Date.parse(sale.soldAt),
        },
      );
      if (sale.presentationId) {
        const presentation = await redis.get<LivePresentation>(
          presentationKey(sale.presentationId),
        );
        if (!presentation || presentation.saleId !== sale.id)
          throw new SalesError(
            "Presentation missing or mismatched; review required.",
            409,
          );
        guards.push({
          key: presentationKey(presentation.id),
          value: presentation,
        });
        writes.push({
          key: presentationKey(presentation.id),
          value: {
            ...presentation,
            productId: replacement.id,
            sku: replacement.sku,
          },
        });
      }
    }
  }
  const ids = [...new Set([sale.productId, next.productId])];
  if (sale.status === "completed") {
    const aggregates = await Promise.all(
      ids.map((id) =>
        redis.get<Parameters<typeof adjustAggregate>[0]>(PL.aggregate(id)),
      ),
    );
    const map = new Map(ids.map((id, i) => [id, aggregates[i]]));
    map.set(
      sale.productId,
      adjustAggregate(map.get(sale.productId) ?? null, sale, -1),
    );
    map.set(
      next.productId,
      adjustAggregate(map.get(next.productId) ?? null, next, 1),
    );
    ids.forEach((id, i) => {
      guards.push({ key: PL.aggregate(id), value: aggregates[i] });
      writes.push({ key: PL.aggregate(id), value: map.get(id) });
    });
  }
  if (stockChange) {
    for (const id of ids) {
      const version = await redis.get<number>(KEYS.productVersion(id));
      if (
        version !== null &&
        (!Number.isSafeInteger(Number(version)) ||
          Number(version) < 0 ||
          Number(version) >= Number.MAX_SAFE_INTEGER)
      )
        throw new SalesError("Invalid product version; review required.", 409);
      guards.push({ key: KEYS.productVersion(id), value: version });
      writes.push({
        key: KEYS.productVersion(id),
        value: Number(version ?? 0) + 1,
      });
    }
    writes.push({ key: KEYS.products, value: nextProducts });
    if (newTx.length)
      writes.push({
        key: Intake.inventoryTransactions,
        value: [...transactions, ...newTx],
      });
  }
  writes.push({ key: saleKeyOf(sale.id), value: next });
  const event = {
    id: newId("aud"),
    action: productChanged ? "product_changed" : "price_changed",
    saleId: sale.id,
    liveOrderNumber: sale.liveOrderNumber,
    at,
    operator: input.operator,
    reason: input.reason,
    before: { ...sale, name: oldProduct.name },
    after: { ...next, name: replacement.name },
  };
  await commit(
    input.idempotencyKey,
    fingerprint,
    guards,
    writes,
    [{ key: saleAuditKey(sale.id), value: event }],
    zops,
    NAMESPACE,
  );
  return { replayed: false, sale: next };
}
