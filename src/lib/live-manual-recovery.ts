import { createHash } from "node:crypto";
import { redis, KEYS, scanKeys } from "./kv";
import { PL, type Allocation } from "./provisional-live";
import { REAL_ACTIVE_KEY } from "./live-mode-guard";
import { KEYS as Intake, getLotsWithRemaining, newId } from "./intake-db";
import {
  SalesError,
  saleKeyOf,
  saleAuditKey,
  presentationKey,
  deriveSaleFinancials,
  type SaleRecord,
} from "./sales-analytics";
import type { LiveSession, LivePresentation } from "./live-types";
import type { Product } from "./types";
import type { InventoryTransaction } from "./intake-types";

import {RECOVERY_NAME,RECOVERY_ID,EXPECTED_PROVISIONAL_COUNT,isRecoveredManualSession} from './manual-recovery-scope';
export {RECOVERY_NAME,RECOVERY_ID,EXPECTED_PROVISIONAL_COUNT} from './manual-recovery-scope';
export interface ManualRecovery {
  id: typeof RECOVERY_ID;
  convertedAt: string;
  operator: string;
  reason: string;
  saleIds: string[];
}
export const recoveryAuditKey = (id: string) =>
  `amoruh:live:manual_recovery_audit:${id}`;
export interface Guard {
  key: string;
  value: unknown;
}
export interface Write {
  key: string;
  value: unknown;
}
interface Aggregate {
  completedSaleCount: number;
  completedUnitsSold?: number;
  completedSalesRevenue: number;
}
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const assertReason = (reason: string, operator: string) => {
  if (
    !reason?.trim() ||
    reason.length > 1000 ||
    !operator?.trim() ||
    operator.length > 100
  )
    throw new SalesError(
      "Enter an operator name and a correction/conversion reason (maximum 1000 characters).",
    );
};

// Snapshot CAS and durable request marker cover the COMPLETE mutation. No
// ordinary ended-session or reservation-backed editing guard is loosened.
const SCRIPT = `
local previous=redis.call('GET',KEYS[1])
if previous then
 local saved=cjson.decode(previous)
 if saved.fingerprint~=ARGV[2] then return 'KEY_REUSED' end
 return 'REPLAY'
end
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
  if not ok then current=raw end
  if not equal(current,g.value) then return 'CONFLICT' end
 end
end
local function kind(key)
 local result=redis.call('TYPE',key)
 if type(result)=='table' then return result.ok end
 return result
end
for _,a in ipairs(p.audits) do
 local t=kind(KEYS[a.i]); if t~='none' and t~='list' then return 'BAD_STORAGE' end
end
for _,z in ipairs(p.zops) do
 local t=kind(KEYS[z.i]); if t~='none' and t~='zset' then return 'BAD_STORAGE' end
end
local version=redis.call('GET',KEYS[p.version])
if version and (not string.match(version,'^%d+$') or tonumber(version)>=9007199254740991) then return 'BAD_STORAGE' end
for _,w in ipairs(p.writes) do redis.call('SET',KEYS[w.i],w.value) end
for _,a in ipairs(p.audits) do redis.call('RPUSH',KEYS[a.i],a.value) end
for _,z in ipairs(p.zops) do
 if z.op=='ZREM' then redis.call('ZREM',KEYS[z.i],z.member)
 else redis.call('ZADD',KEYS[z.i],z.score,z.member) end
end
redis.call('INCR',KEYS[p.version])
redis.call('SET',KEYS[1],p.marker)
return 'OK'
`;
type Zop = { key: string; op: "ZREM" | "ZADD"; member: string; score?: number };
export async function commit(
  key: string,
  fingerprint: string,
  guards: Guard[],
  writes: Write[],
  audits: { key: string; value: unknown }[],
  zops: Zop[] = [],
  namespace = `amoruh:live:manual_recovery_idem:${RECOVERY_ID}`,
) {
  if (zops.some((z) => z.op === "ZADD" && !Number.isFinite(z.score)))
    throw new SalesError(
      "Invalid history timestamp; no correction applied.",
      409,
    );
  const keys = [`${namespace}:${key}`];
  const index = (key: string) => {
    let i = keys.indexOf(key);
    if (i < 0) {
      i = keys.length;
      keys.push(key);
    }
    return i + 1;
  };
  const p = {
    guards: guards.map((g) => ({ i: index(g.key), value: g.value ?? null })),
    writes: writes.map((w) => ({
      i: index(w.key),
      value: JSON.stringify(w.value),
    })),
    audits: audits.map((a) => ({
      i: index(a.key),
      value: JSON.stringify(a.value),
    })),
    zops: zops.map((z) => ({
      ...z,
      score: String(z.score ?? 0),
      i: index(z.key),
    })),
    version: index(KEYS.version),
    marker: JSON.stringify({ fingerprint }),
  };
  const result = await redis.eval<string[], string>(SCRIPT, keys, [
    JSON.stringify(p),
    fingerprint,
  ]);
  if (result === "BAD_STORAGE")
    throw new SalesError(
      "Invalid audit/index/version storage type. Nothing was applied; administrator review required.",
      409,
    );
  if (result === "CONFLICT")
    throw new SalesError(
      "Sales, inventory or session changed. Refresh the preview before retrying.",
      409,
    );
  if (result === "KEY_REUSED")
    throw new SalesError(
      "Request key was already used for a different correction.",
      409,
    );
  return result;
}
async function readJson<T>(keys: string[]) {
  const values: (T | null)[] = [];
  for (let i = 0; i < keys.length; i += 100)
    values.push(...(await redis.mget<(T | null)[]>(...keys.slice(i, i + 100))));
  return values;
}
async function targetSession() {
  const keys = await scanKeys("amoruh:live:session:*");
  const sessions = (await readJson<LiveSession>(keys)).filter(
    (s): s is LiveSession => !!s && s.name === RECOVERY_NAME,
  );
  if (sessions.length !== 1)
    throw new SalesError(
      "Expected exactly one session named " +
        RECOVERY_NAME +
        ". Found " +
        sessions.length +
        "; nothing can be applied.",
      409,
    );
  const session = sessions[0];
  if (
    !Number.isFinite(Date.parse(session.startedAt)) ||
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(session.startedAt)) !== "2026-12-06"
  )
    throw new SalesError(
      "Recovery is restricted to the December 6, 2026 New York LIVE date.",
      409,
    );
  if (
    session.status !== "ended" ||
    (await redis.get(REAL_ACTIVE_KEY)) === session.id
  )
    throw new SalesError(
      "This recovery is only for the completed, inactive LIVE.",
      409,
    );
  if (session.manualRecovery && session.manualRecovery.id !== RECOVERY_ID)
    throw new SalesError(
      "Unknown recovery state; manual review required.",
      409,
    );
  return session;
}
async function sessionSales(id: string) {
  // Read canonical records as well as indexes: an orphan sale must not be omitted.
  const keys = (await scanKeys("amoruh:sales:*")).filter(
    (k) => !k.slice("amoruh:sales:".length).includes(":"),
  );
  return (await readJson<SaleRecord>(keys))
    .filter((s): s is SaleRecord => !!s && s.liveSessionId === id)
    .sort((a, b) => a.id.localeCompare(b.id));
}
export function checkCommitment(
  sale: SaleRecord,
  transactions: InventoryTransaction[],
) {
  const c = sale.provisional;
  if (
    !c ||
    c.engine !== "v1" ||
    !Number.isInteger(sale.quantity) ||
    sale.quantity <= 0 ||
    !Number.isInteger(c.committedQuantity) ||
    c.committedQuantity < 0 ||
    c.committedQuantity > sale.quantity ||
    !Number.isFinite(sale.price) ||
    sale.price < 0 ||
    !(
      sale.landedCostAtSale === null ||
      (Number.isFinite(sale.landedCostAtSale) && sale.landedCostAtSale >= 0)
    )
  )
    throw new SalesError(
      `Invalid commitment or frozen cost on ${sale.id}; review before recovery.`,
      409,
    );
  if ((sale.oversoldQuantity ?? 0) !== sale.quantity - c.committedQuantity)
    throw new SalesError(`Oversell/commitment mismatch on ${sale.id}.`, 409);
  const expected = new Map<string, number>();
  for (const a of c.allocations) {
    if (
      !Number.isInteger(a.quantity) ||
      a.quantity <= 0 ||
      expected.has(a.lotId)
    )
      throw new SalesError(`Invalid FIFO allocation on ${sale.id}.`, 409);
    expected.set(a.lotId, a.quantity);
  }
  if ([...expected.values()].reduce((n, q) => n + q, 0) > c.committedQuantity)
    throw new SalesError(
      `FIFO allocation exceeds commitment on ${sale.id}.`,
      409,
    );
  const held = new Map<string, number>();
  for (const tx of transactions.filter((t) => t.saleId === sale.id)) {
    if (!Number.isInteger(tx.quantityDelta))
      throw new SalesError("Invalid inventory ledger amount.", 409);
    const key = tx.productId + "|" + tx.lotId;
    held.set(key, (held.get(key) ?? 0) - tx.quantityDelta);
  }
  const net = [...held].filter(([, q]) => q !== 0);
  if (
    net.length !== expected.size ||
    net.some(
      ([key, q]) =>
        expected.get(key.slice(sale.productId.length + 1)) !== q ||
        !key.startsWith(sale.productId + "|"),
    )
  )
    throw new SalesError(
      `FIFO ledger differs from the held allocations on ${sale.id}; recovery is blocked.`,
      409,
    );
}
export function checkLotIdentity(sale: SaleRecord, lots: unknown) {
  for (const allocation of sale.provisional!.allocations) {
    if (
      !Array.isArray(lots) ||
      !lots.some(
        (l) =>
          l.id === allocation.lotId &&
          l.productId === sale.productId &&
          l.poId === allocation.poId &&
          l.poLineId === allocation.poLineId,
      )
    )
      throw new SalesError(
        `Missing or mismatched original FIFO lot on ${sale.id}.`,
        409,
      );
  }
}
export function adjustAggregate(
  raw: Aggregate | null,
  sale: SaleRecord,
  direction: 1 | -1,
) {
  const base = raw ?? {
    completedSaleCount: 0,
    completedUnitsSold: 0,
    completedSalesRevenue: 0,
  };
  if (
    !Number.isFinite(base.completedSaleCount) ||
    !Number.isFinite(base.completedSalesRevenue) ||
    !Number.isFinite(base.completedUnitsSold ?? base.completedSaleCount)
  )
    throw new SalesError(
      "Invalid product accounting aggregate; review required.",
      409,
    );
  const next = {
    ...base,
    completedSaleCount: base.completedSaleCount + direction,
    completedUnitsSold:
      (base.completedUnitsSold ?? base.completedSaleCount) +
      direction * sale.quantity,
    completedSalesRevenue:
      Math.round((base.completedSalesRevenue + direction * sale.price) * 100) /
      100,
  };
  if (
    next.completedSaleCount < 0 ||
    next.completedUnitsSold < 0 ||
    next.completedSalesRevenue < 0
  )
    throw new SalesError(
      "Accounting aggregate does not cover this sale; review before correction.",
      409,
    );
  return next;
}
async function conversionPlan() {
  const session = await targetSession();
  const sales = await sessionSales(session.id);
  const [products, transactions, active] = await Promise.all([
    redis.get<Product[]>(KEYS.products),
    redis.get<InventoryTransaction[]>(Intake.inventoryTransactions),
    redis.get<string>(REAL_ACTIVE_KEY),
  ]);
  if (!products || !transactions)
    throw new SalesError(
      "Catalog or inventory ledger is missing; review before recovery.",
      409,
    );
  const productIds = [...new Set(sales.map((s) => s.productId))].sort();
  const aggregateKeys = productIds.map(PL.aggregate),
    aggregates = await readJson<Aggregate>(aggregateKeys);
  const lotKeys = productIds.map(Intake.lots),
    lots = await readJson<unknown>(lotKeys);
  const guards: Guard[] = [
    { key: PL.session(session.id), value: session },
    { key: KEYS.products, value: products },
    { key: Intake.inventoryTransactions, value: transactions },
    { key: REAL_ACTIVE_KEY, value: active },
    ...aggregateKeys.map((key, i) => ({ key, value: aggregates[i] })),
    ...sales.map((s) => ({ key: saleKeyOf(s.id), value: s })),
    ...lotKeys.map((key, i) => ({ key, value: lots[i] })),
  ];
  const issues: string[] = [];
  if (!session.manualRecovery) {
    if (session.saleWorkflow !== "provisional")
      issues.push("Session is not using the provisional workflow.");
    if (
      sales.length !== EXPECTED_PROVISIONAL_COUNT ||
      sales.some(
        (s) =>
          s.status !== "provisional" ||
          s.provisional?.state !== "reserved" ||
          s.provisional?.source !== "tiktok",
      )
    )
      issues.push(
        "Expected exactly 217 currently provisional TikTok sales with active reservations; mixed or changed state needs review.",
      );
    const indexed = await redis.zrange<string[]>(PL.sales(session.id), 0, -1),
      reserved = new Set(
        await redis.zrange<string[]>("amoruh:live:reserved_sales", 0, -1),
      );
    if (
      indexed.length !== sales.length ||
      sales.some((s) => !indexed.includes(s.id) || !reserved.has(s.id))
    )
      issues.push("Sale/reservation indexes are incomplete or inconsistent.");
    for (const sale of sales) {
      try {
        checkCommitment(sale, transactions);
        checkLotIdentity(sale, lots[productIds.indexOf(sale.productId)]);
      } catch (e) {
        issues.push(e instanceof Error ? e.message : "Invalid commitment");
      }
      const product = products.find((p) => p.id === sale.productId);
      if (!product) issues.push("Missing product " + sale.productId);
      else if (
        !Number.isSafeInteger(product.inventory) ||
        product.inventory < 0
      )
        issues.push("Invalid available stock for " + sale.productId);
    }
  }
  const knownFinancials = sales
    .filter((s) => s.status !== "canceled")
    .map(deriveSaleFinancials)
    .filter((f) => f.totalCost !== null);
  const totals = {
    costOfGoods:
      Math.round(knownFinancials.reduce((n, f) => n + f.totalCost!, 0) * 100) /
      100,
    knownGrossProfit: knownFinancials.length
      ? Math.round(knownFinancials.reduce((n, f) => n + f.profit!, 0) * 100) /
        100
      : null,
    entries: sales.length,
    provisional: sales.filter((s) => s.status === "provisional").length,
    confirmed: sales.filter((s) => s.status === "completed").length,
    canceled: sales.filter((s) => s.status === "canceled").length,
    revenue:
      Math.round(
        sales
          .filter((s) => s.status !== "canceled")
          .reduce((n, s) => n + s.price, 0) * 100,
      ) / 100,
    committedUnits: sales
      .filter(
        (s) =>
          s.provisional?.state === "reserved" ||
          s.provisional?.state === "finalized",
      )
      .reduce((n, s) => n + (s.provisional?.committedQuantity ?? 0), 0),
    missingCost: sales.filter((s) => s.landedCostAtSale === null).length,
  };
  const previewHash = hash({
    session,
    sales,
    products,
    transactions,
    aggregates,
    lots,
  });
  return {
    session,
    sales,
    products,
    transactions,
    aggregates,
    aggregateKeys,
    guards,
    issues,
    totals,
    previewHash,
  };
}
export async function previewManualRecovery() {
  const p = await conversionPlan();
  return {
    session: p.session,
    previewHash: p.previewHash,
    issues: p.issues,
    totals: p.totals,
    expectedCount: EXPECTED_PROVISIONAL_COUNT,
    sales: p.sales.map((s) => ({
      sale: s,
      financials: deriveSaleFinancials(s),
    })),
    products: p.products.map((p) => ({
      id: p.id,
      brand: p.brand,
      name: p.name,
      sku: p.sku,
      barcode: p.barcode,
      size: p.size,
      concentration: p.concentration,
      condition: p.condition,
      inventory: p.inventory,
    })),
  };
}
export async function finalizeManualRecovery(input: {
  previewHash: string;
  confirmationName: string;
  reason: string;
  operator: string;
}) {
  assertReason(input.reason, input.operator);
  if (input.confirmationName !== RECOVERY_NAME)
    throw new SalesError("Type the exact LIVE session name to confirm.");
  const p = await conversionPlan();
  if (p.session.manualRecovery)
    return {
      converted: false,
      alreadyConverted: true,
      sessionId: p.session.id,
    };
  if (p.previewHash !== input.previewHash)
    throw new SalesError(
      "Preview changed. Refresh and review the latest totals before applying.",
      409,
    );
  if (p.issues.length) throw new SalesError(p.issues.join(" "), 409);
  const at = new Date().toISOString();
  const nextSession: LiveSession = {
    ...p.session,
    saleWorkflow: "manual",
    manualRecovery: {
      id: RECOVERY_ID,
      convertedAt: at,
      operator: input.operator.trim(),
      reason: input.reason.trim(),
      saleIds: p.sales.map((s) => s.id),
    },
  };
  const writes: Write[] = [
    { key: PL.session(p.session.id), value: nextSession },
  ];
  const audit = {
    key: recoveryAuditKey(p.session.id),
    value: {
      action: "finalized_manual",
      at,
      operator: input.operator,
      reason: input.reason,
      before: p.session,
      after: nextSession,
      totals: p.totals,
    },
  };
  const audits: { key: string; value: unknown }[] = [audit];
  const nextAggregates = new Map(
    p.aggregateKeys.map((k, i) => [k, p.aggregates[i]]),
  );
  for (const sale of p.sales) {
    const next: SaleRecord = {
      ...sale,
      status: "completed",
      saleVersion: (sale.saleVersion ?? 0) + 1,
      manualRecoveryId: RECOVERY_ID,
      provisional: {
        ...sale.provisional!,
        source: "manual",
        state: "finalized",
        lastResult: "finalized_manual",
      },
    };
    writes.push({ key: saleKeyOf(sale.id), value: next });
    const key = PL.aggregate(sale.productId);
    nextAggregates.set(
      key,
      adjustAggregate(nextAggregates.get(key) ?? null, sale, 1),
    );
    audits.push({
      key: saleAuditKey(sale.id),
      value: {
        id: newId("aud"),
        saleId: sale.id,
        liveOrderNumber: sale.liveOrderNumber,
        action: "finalized_manual",
        at,
        operator: input.operator,
        reason: input.reason,
        before: sale,
        after: next,
      },
    });
  }
  for (const [key, value] of nextAggregates) writes.push({ key, value });
  await commit(
    "convert:" + p.session.id,
    p.previewHash,
    p.guards,
    writes,
    audits,
    p.sales.map((s) => ({
      key: "amoruh:live:reserved_sales",
      op: "ZREM",
      member: s.id,
    })),
  );
  return {
    converted: true,
    alreadyConverted: false,
    sessionId: p.session.id,
    entries: p.sales.length,
  };
}

export interface RecoveryCorrection {
  sessionId: string;
  saleId: string;
  expectedVersion: number;
  action: "edit" | "cancel";
  newProductId?: string;
  newPrice?: number;
  operator: string;
  reason: string;
  idempotencyKey: string;
  stockCorrectionConfirmed?: boolean;
}
export async function correctRecoveredSale(input: RecoveryCorrection) {
  assertReason(input.reason, input.operator);
  if (typeof input.idempotencyKey!=="string" || !/^[A-Za-z0-9_-]{8,180}$/.test(input.idempotencyKey))
    throw new SalesError("A valid idempotency key is required.");
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)
    throw new SalesError("Sale version required. Refresh this order.");
  if (input.action !== "edit" && input.action !== "cancel")
    throw new SalesError("Unsupported correction action.");
  if (
    input.newPrice !== undefined &&
    (!Number.isFinite(input.newPrice) ||
      input.newPrice < 0 ||
      Math.abs(Math.round(input.newPrice * 100) - input.newPrice * 100) > 1e-8)
  )
    throw new SalesError(
      "Enter a non-negative price with at most two decimals.",
    );
  const fingerprint = hash(input);
  const markerKey = `amoruh:live:manual_recovery_idem:${RECOVERY_ID}:${input.idempotencyKey}`;
  const replay = await redis.get<{ fingerprint: string }>(markerKey);
  if (replay) {
    if (replay.fingerprint !== fingerprint)
      throw new SalesError(
        "Request key was already used for a different correction.",
        409,
      );
    return { replayed: true };
  }
  const session = await targetSession();
  if (
    session.id !== input.sessionId ||
    session.manualRecovery?.id !== RECOVERY_ID ||
    !isRecoveredManualSession(session) ||
    !session.manualRecovery.saleIds.includes(input.saleId)
  )
    throw new SalesError(
      "Only converted records in this one recovery session may be corrected.",
      409,
    );
  const sale = await redis.get<SaleRecord>(saleKeyOf(input.saleId));
  if (
    !sale ||
    sale.liveSessionId !== session.id ||
    sale.manualRecoveryId !== RECOVERY_ID ||
    sale.status !== "completed" ||
    sale.provisional?.state !== "finalized" ||
    sale.provisional.source !== "manual"
  )
    throw new SalesError(
      "Only active confirmed sales from this recovery can be corrected. Cancelled records stay in the audit trail.",
      409,
    );
  if ((sale.saleVersion ?? 0) !== input.expectedVersion)
    throw new SalesError("Sale changed. Reload it before correcting.", 409);
  const [products, transactions] = await Promise.all([
    redis.get<Product[]>(KEYS.products),
    redis.get<InventoryTransaction[]>(Intake.inventoryTransactions),
  ]);
  if (!products || !transactions)
    throw new SalesError("Catalog or inventory ledger missing.", 409);
  checkCommitment(sale, transactions);
  const oldProduct = products.find((p) => p.id === sale.productId);
  if (!oldProduct) throw new SalesError("Original product missing.", 409);
  const productChanged =
    input.action === "edit" &&
    input.newProductId !== undefined &&
    input.newProductId !== sale.productId;
  const replacement = productChanged
    ? products.find((p) => p.id === input.newProductId)
    : oldProduct;
  if (!replacement) throw new SalesError("Replacement product not found.", 404);
  if (
    [oldProduct, replacement].some(
      (p) => !Number.isSafeInteger(p.inventory) || p.inventory < 0,
    )
  )
    throw new SalesError(
      "Invalid available stock; review inventory before correcting.",
      409,
    );
  const at = new Date().toISOString(),
    next: SaleRecord = {
      ...sale,
      provisional: { ...sale.provisional },
      saleVersion: sale.saleVersion + 1,
    };
  const guards: Guard[] = [
    { key: PL.session(session.id), value: session },
    { key: saleKeyOf(sale.id), value: sale },
    { key: KEYS.products, value: products },
    { key: Intake.inventoryTransactions, value: transactions },
  ];
  const originalLots = await redis.get(Intake.lots(sale.productId));
  checkLotIdentity(sale, originalLots);
  guards.push({ key: Intake.lots(sale.productId), value: originalLots });
  const writes: Write[] = [],
    zops: Zop[] = [],
    newTx: InventoryTransaction[] = [];
  let nextProducts = products;
  const stockChange = input.action === "cancel" || productChanged;
  if (stockChange && !input.stockCorrectionConfirmed)
    throw new SalesError(
      "Explicit confirmation that the original committed stock can be restored is required.",
    );
  if (stockChange) {
    nextProducts = products.map((p) =>
      p.id === oldProduct.id
        ? { ...p, inventory: p.inventory + sale.provisional!.committedQuantity }
        : p,
    );
    for (const a of sale.provisional!.allocations)
      newTx.push({
        id: newId("txn"),
        productId: sale.productId,
        poId: a.poId,
        poLineId: a.poLineId,
        lotId: a.lotId,
        quantityDelta: a.quantity,
        reason: "sale_reversal",
        saleId: sale.id,
        receivingEventId: null,
        operator: input.operator,
        timestamp: at,
      });
  }
  if (input.action === "cancel") {
    next.status = "canceled";
    next.canceledAt = at;
    next.canceledBy = input.operator;
    next.provisional!.state = "released";
    next.provisional!.lastResult = "manual_recovery_cancel";
  } else {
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
      next.productId = replacement.id;
      next.sku = replacement.sku;
      next.lotId = allocations[0]?.lotId ?? null;
      next.landedCostAtSale =
        remaining && !(replacement.cost > 0)
          ? null
          : Math.round((cost / sale.quantity) * 10000) / 10000;
      next.oversoldQuantity = null;
      next.provisional = {
        ...next.provisional!,
        state: "finalized",
        committedQuantity: sale.quantity,
        allocations,
        lastResult: "manual_recovery_product_changed",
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
          reason: "sale",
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
  const aggregates = await readJson<Aggregate>(ids.map(PL.aggregate));
  const map = new Map(ids.map((id, i) => [id, aggregates[i]]));
  map.set(
    sale.productId,
    adjustAggregate(map.get(sale.productId) ?? null, sale, -1),
  );
  if (next.status === "completed")
    map.set(
      next.productId,
      adjustAggregate(map.get(next.productId) ?? null, next, 1),
    );
  ids.forEach((id, i) => {
    guards.push({ key: PL.aggregate(id), value: aggregates[i] });
    writes.push({ key: PL.aggregate(id), value: map.get(id) });
  });
  if (stockChange) {
    for (const id of ids) {
      const version = await redis.get<number>(KEYS.productVersion(id));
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
    action:
      input.action === "cancel"
        ? "manual_recovery_cancel"
        : "manual_recovery_edit",
    saleId: sale.id,
    liveOrderNumber: sale.liveOrderNumber,
    at,
    operator: input.operator,
    reason: input.reason,
    before: sale,
    after: next,
  };
  await commit(
    input.idempotencyKey,
    fingerprint,
    guards,
    writes,
    [
      { key: saleAuditKey(sale.id), value: event },
      { key: recoveryAuditKey(session.id), value: event },
    ],
    zops,
  );
  return { replayed: false, sale: next };
}
