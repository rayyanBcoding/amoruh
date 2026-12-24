import { createHash } from "node:crypto";
import { redis, KEYS as Core } from "./kv";
import { KEYS as Intake, newId } from "./intake-db";
import { REAL_ACTIVE_KEY } from "./live-mode-guard";
import { canCorrectProvisionalPrice } from "./provisional-price-correction";
import {
  saleKeyOf,
  saleAuditKey,
  SalesError,
  type SaleRecord,
  type SaleAuditEvent,
} from "./sales-analytics";
import { PL, type Allocation } from "./provisional-live";
import type { LiveSession } from "./live-types";
import type { Product } from "./types";
import type { InventoryTransaction, InventoryLot } from "./intake-types";
export const canCancelProvisionalSale = canCorrectProvisionalPrice;
export interface ProvisionalCancellation {
  sessionId: string;
  saleId: string;
  expectedVersion: number;
  operator: string;
  reason: string;
  stockRestorationConfirmed: boolean;
  idempotencyKey: string;
}
// Complete CAS + preflight before any writes. No receipt, lot, price, cost,
// auction, presentation, session, binding, or confirmed aggregate is rewritten.
const SCRIPT = `
local previous=redis.call('GET',KEYS[1])
if previous then
 if cjson.decode(previous).fingerprint~=ARGV[2] then return 'KEY_REUSED' end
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
  local ok,current=pcall(cjson.decode,raw);if not ok then current=raw end
  if not equal(current,g.value) then return 'CONFLICT' end
 end
end
local function kind(k)
 local t=redis.call('TYPE',k);if type(t)=='table' then return t.ok end;return t
end
local at=kind(KEYS[p.audit]);if at~='none' and at~='list' then return 'BAD_STORAGE' end
if kind(KEYS[p.reserved])~='zset' then return 'BAD_STORAGE' end
if not redis.call('ZSCORE',KEYS[p.reserved],p.saleId) then return 'CONFLICT' end
local version=redis.call('GET',KEYS[p.version])
if version and (not string.match(version,'^%d+$') or tonumber(version)>=9007199254740991) then return 'BAD_STORAGE' end
for _,w in ipairs(p.writes) do redis.call('SET',KEYS[w.i],w.value) end
redis.call('RPUSH',KEYS[p.audit],p.auditValue)
redis.call('ZREM',KEYS[p.reserved],p.saleId)
redis.call('INCR',KEYS[p.version])
redis.call('SET',KEYS[1],p.marker)
return 'OK'
`;
export async function cancelProvisionalSale(
  input: ProvisionalCancellation,
): Promise<SaleRecord> {
  if (
    typeof input.sessionId !== "string" ||
    !input.sessionId ||
    typeof input.saleId !== "string" ||
    !input.saleId
  )
    throw new SalesError("Session and sale are required.");
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)
    throw new SalesError("Current sale version required. Refresh this order.");
  if (
    typeof input.operator !== "string" ||
    !input.operator.trim() ||
    input.operator.length > 100 ||
    typeof input.reason !== "string" ||
    !input.reason.trim() ||
    input.reason.length > 1000
  )
    throw new SalesError("Enter an operator and cancellation reason.");
  if (input.stockRestorationConfirmed !== true)
    throw new SalesError(
      "Confirm that the reserved units were not shipped or are physically in hand and sellable.",
    );
  if (
    typeof input.idempotencyKey !== "string" ||
    !/^[A-Za-z0-9_-]{8,180}$/.test(input.idempotencyKey)
  )
    throw new SalesError("A valid cancellation request key is required.");
  const operator = input.operator.trim(),
    reason = input.reason.trim();
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        input.sessionId,
        input.saleId,
        input.expectedVersion,
        operator,
        reason,
        true,
      ]),
    )
    .digest("hex");
  const markerKey =
    "amoruh:live:provisional_cancel_idem:" + input.idempotencyKey;
  const prior = await redis.get<{ fingerprint: string }>(markerKey);
  if (prior) {
    if (prior.fingerprint !== fingerprint)
      throw new SalesError(
        "Request key already used for a different cancellation.",
        409,
      );
    const existing = await redis.get<SaleRecord>(saleKeyOf(input.saleId));
    if (!existing) throw new SalesError("Sale not found.", 404);
    return existing;
  }
  const [sale, session, active] = await Promise.all([
    redis.get<SaleRecord>(saleKeyOf(input.saleId)),
    redis.get<LiveSession>(PL.session(input.sessionId)),
    redis.get<string>(REAL_ACTIVE_KEY),
  ]);
  if (!sale) throw new SalesError("Sale not found.", 404);
  if (
    !canCancelProvisionalSale(session, sale) ||
    (session!.status === "active" && active !== input.sessionId)
  )
    throw new SalesError(
      "Only an unreconciled reserved provisional sale can be cancelled here. Paid/refunded/returned orders need reconciliation review.",
      409,
    );
  if ((sale.saleVersion ?? 0) !== input.expectedVersion)
    throw new SalesError("This sale changed. Refresh before cancelling.", 409);
  const c = sale.provisional!;
  if (
    !Number.isSafeInteger(sale.quantity) ||
    sale.quantity < 1 ||
    !Number.isSafeInteger(c.committedQuantity) ||
    c.committedQuantity < 0 ||
    c.committedQuantity > sale.quantity ||
    !Array.isArray(c.allocations)
  )
    throw new SalesError(
      "Reservation quantity needs review; nothing changed.",
      409,
    );
  const [products, transactions, pv, reservedIds, lots] = await Promise.all([
    redis.get<Product[]>(Core.products),
    redis.get<InventoryTransaction[]>(Intake.inventoryTransactions),
    redis.get<number>(Core.productVersion(sale.productId)),
    redis.zrange<string[]>("amoruh:live:reserved_sales", 0, -1),
    redis.get<InventoryLot[]>(Intake.lots(sale.productId)),
  ]);
  const product = products?.find((p) => p.id === sale.productId);
  if (
    !product ||
    !Number.isSafeInteger(product.inventory) ||
    product.inventory < 0 ||
    !Number.isSafeInteger(product.inventory + c.committedQuantity) ||
    !reservedIds.includes(sale.id)
  )
    throw new SalesError(
      "Product/active reservation needs review; nothing changed.",
      409,
    );
  if (
    pv !== null &&
    (!Number.isSafeInteger(Number(pv)) ||
      Number(pv) < 0 ||
      Number(pv) >= Number.MAX_SAFE_INTEGER)
  )
    throw new SalesError("Inventory version needs review.", 409);
  const expected = new Map<string, Allocation>();
  for (const a of c.allocations) {
    if (
      !a.lotId ||
      expected.has(a.lotId) ||
      !Number.isSafeInteger(a.quantity) ||
      a.quantity <= 0 ||
      !lots?.some(
        (l) =>
          l.id === a.lotId &&
          l.productId === sale.productId &&
          l.poId === a.poId &&
          l.poLineId === a.poLineId,
      )
    )
      throw new SalesError("FIFO allocation needs review.", 409);
    expected.set(a.lotId, a);
  }
  if (
    [...expected.values()].reduce((n, a) => n + a.quantity, 0) >
    c.committedQuantity
  )
    throw new SalesError("FIFO quantity exceeds the actual commitment.", 409);
  // Corrections retain prior products' fully reversed entries for audit.
  // Validate the net holding by BOTH product and lot, never ignore a foreign
  // outstanding commitment or combine equal lot IDs across products.
  const held = new Map<string, number>();
  const heldKey = (productId: string, lotId: string) =>
    JSON.stringify([productId, lotId]);
  for (const t of transactions ?? []) {
    if (t.saleId !== sale.id) continue;
    if (!Number.isSafeInteger(t.quantityDelta))
      throw new SalesError("Reservation ledger needs review.", 409);
    const key = heldKey(t.productId, t.lotId);
    held.set(key, (held.get(key) ?? 0) - t.quantityDelta);
  }
  const expectedHeld = new Map(
    [...expected].map(([lotId, a]) => [heldKey(sale.productId, lotId), a.quantity]),
  );
  for (const [key, quantity] of expectedHeld)
    if (held.get(key) !== quantity)
      throw new SalesError(
        "Reservation ledger/FIFO changed; review before cancelling.",
        409,
      );
  for (const [key, quantity] of held)
    if (quantity !== (expectedHeld.get(key) ?? 0))
      throw new SalesError(
        "Reservation ledger contains an unrecognized held quantity.",
        409,
      );
  const at = new Date().toISOString();
  const updated: SaleRecord = {
    ...sale,
    status: "canceled",
    saleVersion: input.expectedVersion + 1,
    canceledAt: at,
    canceledBy: operator,
    provisional: { ...c, state: "released", lastResult: "cancelled" },
  };
  const release: InventoryTransaction[] = [...expected.values()].map((a) => ({
    id: newId("txn"),
    productId: sale.productId,
    poId: a.poId,
    poLineId: a.poLineId,
    lotId: a.lotId,
    quantityDelta: a.quantity,
    reason: "reservation_release",
    saleId: sale.id,
    receivingEventId: null,
    operator,
    timestamp: at,
  }));
  const guards = [
    { key: saleKeyOf(sale.id), value: sale },
    { key: PL.session(input.sessionId), value: session },
    { key: Core.products, value: products },
    { key: Intake.inventoryTransactions, value: transactions },
    { key: Core.productVersion(sale.productId), value: pv },
    { key: Intake.lots(sale.productId), value: lots },
    ...(session!.status === "active"
      ? [{ key: REAL_ACTIVE_KEY, value: active }]
      : []),
  ];
  const writes = [
    { key: saleKeyOf(sale.id), value: updated },
    ...(c.committedQuantity
      ? [
          {
            key: Core.products,
            value: products!.map((p) =>
              p.id === sale.productId
                ? { ...p, inventory: p.inventory + c.committedQuantity }
                : p,
            ),
          },
          {
            key: Core.productVersion(sale.productId),
            value: Number(pv ?? 0) + 1,
          },
        ]
      : []),
    ...(release.length
      ? [
          {
            key: Intake.inventoryTransactions,
            value: [...(transactions ?? []), ...release],
          },
        ]
      : []),
  ];
  const audit: SaleAuditEvent = {
    id: newId("aud"),
    saleId: sale.id,
    liveOrderNumber: sale.liveOrderNumber ?? null,
    action: "canceled",
    at,
    operator,
    reason,
    before: { ...sale },
    after: { ...updated },
  };
  const keys = [markerKey],
    index = (k: string) => {
      let i = keys.indexOf(k);
      if (i < 0) {
        i = keys.length;
        keys.push(k);
      }
      return i + 1;
    };
  const payload = {
    guards: guards.map((g) => ({ i: index(g.key), value: g.value ?? null })),
    writes: writes.map((w) => ({
      i: index(w.key),
      value: JSON.stringify(w.value),
    })),
    audit: index(saleAuditKey(sale.id)),
    auditValue: JSON.stringify(audit),
    reserved: index("amoruh:live:reserved_sales"),
    version: index(Core.version),
    saleId: sale.id,
    marker: JSON.stringify({ fingerprint }),
  };
  const result = await redis.eval<string[], string>(SCRIPT, keys, [
    JSON.stringify(payload),
    fingerprint,
  ]);
  if (result === "KEY_REUSED")
    throw new SalesError(
      "Request key already used for a different cancellation.",
      409,
    );
  if (result === "CONFLICT")
    throw new SalesError(
      "Sale, session or stock changed during cancellation. Refresh and retry.",
      409,
    );
  if (result === "BAD_STORAGE")
    throw new SalesError(
      "Cancellation storage needs review; nothing changed.",
      409,
    );
  if (result !== "OK" && result !== "REPLAY")
    throw new SalesError("Cancellation did not complete.", 409);
  return (await redis.get<SaleRecord>(saleKeyOf(sale.id)))!;
}
