import { createHash } from "node:crypto";
import { redis, KEYS } from "./kv";
import { REAL_ACTIVE_KEY } from "./live-mode-guard";
import { newId } from "./intake-db";
import {
  SalesError,
  saleKeyOf,
  saleAuditKey,
  type SaleRecord,
  type SaleAuditEvent,
} from "./sales-analytics";
import type { LiveSession } from "./live-types";

/** Separate capability: NEVER enable generic edit/cancel/restore on a reservation. */
export function canCorrectProvisionalPrice(
  session: LiveSession | null,
  sale: SaleRecord,
) {
  return (
    !!session &&
    (session.status === "active" || session.status === "ended") &&
    session.saleWorkflow === "provisional" &&
    !session.manualRecovery &&
    sale.liveSessionId === session.id &&
    !sale.manualRecoveryId &&
    sale.status === "provisional" &&
    sale.provisional?.engine === "v1" &&
    sale.provisional.source === "tiktok" &&
    sale.provisional.state === "reserved"
  );
}
export interface ProvisionalPriceCorrection {
  sessionId: string;
  saleId: string;
  newPrice: number;
  expectedVersion: number;
  operator: string;
  reason: string;
  idempotencyKey: string;
}
const markerKey = (id: string) => "amoruh:live:provisional_price_idem:" + id;
// Only sale, audit, invalidation counter and durable request marker are writable.
// Inventory/lots/allocations, sequence, session state, bindings and confirmed
// financial aggregates are deliberately not even passed as write keys.
const SCRIPT = `
local prior=redis.call('GET',KEYS[1])
if prior then
 local saved=cjson.decode(prior)
 if saved.fingerprint~=ARGV[1] then return 'KEY_REUSED' end
 return 'REPLAY'
end
local function equal(a,b)
 if type(a)~=type(b) then return false end
 if type(a)~='table' then return a==b end
 for k,v in pairs(a) do if not equal(v,b[k]) then return false end end
 for k,v in pairs(b) do if a[k]==nil then return false end end
 return true
end
local rawSale=redis.call('GET',KEYS[2])
local rawSession=redis.call('GET',KEYS[3])
if not rawSale or not rawSession then return 'CONFLICT' end
if not equal(cjson.decode(rawSale),cjson.decode(ARGV[2])) then return 'CONFLICT' end
if not equal(cjson.decode(rawSession),cjson.decode(ARGV[3])) then return 'CONFLICT' end
if ARGV[8]=='active' and redis.call('GET',KEYS[4])~=ARGV[4] then return 'CONFLICT' end
local auditType=redis.call('TYPE',KEYS[5])
if type(auditType)=='table' then auditType=auditType.ok end
if auditType~='none' and auditType~='list' then return 'BAD_STORAGE' end
local version=redis.call('GET',KEYS[6])
if version and (not string.match(version,'^%d+$') or tonumber(version)>=9007199254740991) then return 'BAD_STORAGE' end
redis.call('SET',KEYS[2],ARGV[5])
redis.call('RPUSH',KEYS[5],ARGV[6])
redis.call('INCR',KEYS[6])
redis.call('SET',KEYS[1],ARGV[7])
return 'OK'
`;
export async function correctProvisionalPrice(
  input: ProvisionalPriceCorrection,
): Promise<SaleRecord> {
  if (
    typeof input.sessionId !== "string" ||
    !input.sessionId ||
    typeof input.saleId !== "string" ||
    !input.saleId
  )
    throw new SalesError("Session and sale are required.");
  if (
    !Number.isFinite(input.newPrice) ||
    input.newPrice < 0 ||
    !Number.isSafeInteger(Math.round(input.newPrice * 100)) ||
    Math.abs(Math.round(input.newPrice * 100) - input.newPrice * 100) > 1e-8
  )
    throw new SalesError(
      "Enter a non-negative total price with at most two decimal places.",
    );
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
    throw new SalesError("Enter an operator and correction reason.");
  if (
    typeof input.idempotencyKey !== "string" ||
    !/^[A-Za-z0-9_-]{8,180}$/.test(input.idempotencyKey)
  )
    throw new SalesError("A valid correction request key is required.");
  const normalized = {
    ...input,
    operator: input.operator.trim(),
    reason: input.reason.trim(),
  };
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify([
        normalized.sessionId,
        normalized.saleId,
        normalized.newPrice,
        normalized.expectedVersion,
        normalized.operator,
        normalized.reason,
      ]),
    )
    .digest("hex");
  const key = markerKey(input.idempotencyKey);
  const replay = await redis.get<{ fingerprint: string }>(key);
  if (replay) {
    if (replay.fingerprint !== fingerprint)
      throw new SalesError(
        "Request key already used for another correction.",
        409,
      );
    const saved = await redis.get<SaleRecord>(saleKeyOf(input.saleId));
    if (!saved) throw new SalesError("Sale not found.", 404);
    return saved;
  }
  const [sale, session, active] = await Promise.all([
    redis.get<SaleRecord>(saleKeyOf(input.saleId)),
    redis.get<LiveSession>("amoruh:live:session:" + input.sessionId),
    redis.get<string>(REAL_ACTIVE_KEY),
  ]);
  if (!sale) throw new SalesError("Sale not found.", 404);
  if (
    (session?.status === "active" && active !== input.sessionId) ||
    !canCorrectProvisionalPrice(session, sale)
  )
    throw new SalesError(
      "Only an unreconciled reserved provisional order in a real LIVE can have its price corrected. Refresh this order.",
      409,
    );
  if ((sale.saleVersion ?? 0) !== input.expectedVersion)
    throw new SalesError(
      "This order changed. Refresh before correcting its price.",
      409,
    );
  if (sale.price === input.newPrice)
    throw new SalesError("The price is unchanged.");
  const at = new Date().toISOString();
  const updated: SaleRecord = {
    ...sale,
    price: input.newPrice,
    originalPrice: sale.originalPrice ?? sale.price,
    correctedAt: at,
    correctedBy: normalized.operator,
    saleVersion: input.expectedVersion + 1,
  };
  const audit: SaleAuditEvent = {
    id: newId("aud"),
    saleId: sale.id,
    liveOrderNumber: sale.liveOrderNumber ?? null,
    action: "price_changed",
    at,
    operator: normalized.operator,
    reason: normalized.reason,
    before: { ...sale },
    after: { ...updated },
  };
  const result = await redis.eval<string[], string>(
    SCRIPT,
    [
      key,
      saleKeyOf(sale.id),
      "amoruh:live:session:" + input.sessionId,
      REAL_ACTIVE_KEY,
      saleAuditKey(sale.id),
      KEYS.version,
    ],
    [
      fingerprint,
      JSON.stringify(sale),
      JSON.stringify(session),
      input.sessionId,
      JSON.stringify(updated),
      JSON.stringify(audit),
      JSON.stringify({ fingerprint }),
      session!.status,
    ],
  );
  if (result === "CONFLICT")
    throw new SalesError(
      "The order or LIVE changed during correction. Refresh and try again.",
      409,
    );
  if (result === "KEY_REUSED")
    throw new SalesError(
      "Request key already used for another correction.",
      409,
    );
  if (result === "BAD_STORAGE")
    throw new SalesError(
      "Correction storage needs review; no changes were made.",
      409,
    );
  if (result !== "OK" && result !== "REPLAY")
    throw new SalesError("Price correction did not complete.", 409);
  return (await redis.get<SaleRecord>(saleKeyOf(sale.id)))!;
}
