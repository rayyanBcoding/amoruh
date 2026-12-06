import { redis, KEYS, scanKeys } from "./kv";
import { getSession } from "./live-db";
import { REAL_ACTIVE_KEY } from "./live-mode-guard";
import { PL } from "./provisional-live";
import {
  presentationsBySessionZsetKey,
  sessionOrderSeqKey,
  SalesError,
} from "./sales-analytics";
import { KEYS as Intake } from "./intake-db";
import { tiktokRedis } from "./tiktok/store";

// Keep only a boolean tombstone, never session name/date or financial data.
// In-flight legacy record requests must not recreate activity after deletion.
export const deletedSessionKey = (id: string) =>
  `amoruh:live:deleted_session:${id}`;

function references(value: unknown, id: string): boolean {
  if (value === id) return true;
  if (Array.isArray(value)) return value.some((v) => references(v, id));
  return (
    !!value &&
    typeof value === "object" &&
    Object.values(value).some((v) => references(v, id))
  );
}
async function jsonRecordsHaveSession(
  keys: string[],
  id: string,
  client = redis,
) {
  for (let i = 0; i < keys.length; i += 100) {
    const rows = await client.mget<unknown[]>(...keys.slice(i, i + 100));
    if (rows.some((v) => references(v, id))) return true;
  }
  return false;
}
async function tikTokReferences(id: string) {
  // Inspect all stored namespaces, including reverse-only/orphan associations.
  // This is a local-store read; it never contacts the TikTok API.
  for (const client of new Set([redis, tiktokRedis()])) {
    for (const pattern of [
      "amoruh:tiktok:*:session_link:*",
      "amoruh:tiktok:*:room_session:*",
      "amoruh:tiktok:*:live_commitment_room:*",
    ]) {
      const keys: string[] = [];
      let cursor = "0";
      do {
        const page = await client.scan(cursor, { match: pattern, count: 500 });
        cursor = String(page[0]);
        keys.push(...page[1]);
        if (keys.length > 20000)
          throw new SalesError(
            "Too many TikTok links to verify safely; session retained.",
            409,
          );
      } while (cursor !== "0");
      if (
        keys.some((k) =>
          k.endsWith(":session_link:" + encodeURIComponent(id)),
        ) ||
        (await jsonRecordsHaveSession(keys, id, client))
      )
        return true;
    }
  }
  return false;
}

// Validate again atomically after inspection. Only empty metadata/indexes are
// removed. Core business writers bump version; room binding also guards the
// session snapshot. No sale, order, audit, product, or stock key is deleted.
const DELETE_EMPTY = `
local raw=redis.call('GET',KEYS[1])
if not raw then return 'NOT_FOUND' end
if raw~=ARGV[2] then return 'CHANGED' end
local session=cjson.decode(raw)
if session.status~='ended' or redis.call('GET',KEYS[3])==ARGV[1] then return 'ACTIVE' end
if (redis.call('GET',KEYS[4]) or '0')~=ARGV[3] then return 'CHANGED' end
if redis.call('GET',KEYS[5]) or redis.call('GET',KEYS[13]) then return 'LINKED' end
if redis.call('ZCARD',KEYS[8])>0 or redis.call('ZCARD',KEYS[9])>0 then return 'CHANGED' end
if tonumber(redis.call('GET',KEYS[10]) or '0')>0 or tonumber(redis.call('GET',KEYS[11]) or '0')>0 then return 'CHANGED' end
if (redis.call('GET',KEYS[12]) or 'null')~=ARGV[4] then return 'CHANGED' end
redis.call('SET',KEYS[6],'1')
redis.call('DEL',KEYS[1])
redis.call('DEL',KEYS[2])
redis.call('ZREM',KEYS[7],ARGV[1])
for i=8,11 do redis.call('DEL',KEYS[i]) end
redis.call('INCR',KEYS[4])
return 'DELETED'
`;

export async function deleteEmptyLiveSession(id: string) {
  if (!/^live_[A-Za-z0-9_-]+$/.test(id))
    throw new SalesError("Invalid real LIVE session id.", 400);
  const version = (await redis.get<number>(KEYS.version)) ?? 0;
  const session = await getSession(id);
  if (!session) throw new SalesError("LIVE session not found.", 404);
  if (session.status !== "ended" || (await redis.get(REAL_ACTIVE_KEY)) === id)
    throw new SalesError(
      "End this LIVE first. Active sessions cannot be deleted.",
      409,
    );
  const presentationIndex = presentationsBySessionZsetKey(id);
  const [salesKeys, presentationKeys, auditKeys] = await Promise.all([
    scanKeys("amoruh:sales:*"),
    scanKeys("amoruh:live:presentation:*"),
    scanKeys("amoruh:live:sale_audit:*"),
  ]);
  if (salesKeys.length + presentationKeys.length + auditKeys.length > 20000)
    throw new SalesError(
      "History is too large to verify safely; session retained.",
      409,
    );
  const reasons: string[] = [];
  const saleRecords = salesKeys.filter(
    (k) => !k.slice("amoruh:sales:".length).includes(":"),
  );
  if (await jsonRecordsHaveSession(saleRecords, id))
    reasons.push(
      "SaleRecords (including cancelled/refunded sales or provisional reservations)",
    );
  if (
    (await redis.zrange(presentationIndex, 0, 0)).length ||
    (await jsonRecordsHaveSession(presentationKeys, id))
  )
    reasons.push("recorded presentations / auction history");
  if ((await redis.zrange(PL.sales(id), 0, 0)).length)
    reasons.push("committed sale / reservation history");
  if (
    (await redis.get(PL.binding(id))) !== null ||
    (await tikTokReferences(id))
  )
    reasons.push("TikTok room / order bindings");
  if ((await redis.get(`amoruh:live:reconcile_cursor:${id}`)) !== null)
    reasons.push("reconciliation history");
  if (
    Number((await redis.get(PL.sequence(id))) ?? 0) > 0 ||
    Number((await redis.get(sessionOrderSeqKey(id))) ?? 0) > 0
  )
    reasons.push("previously used auction / order numbers");
  const transactions = await redis.get(Intake.inventoryTransactions);
  if (references(transactions, id)) reasons.push("inventory movements");
  for (let i = 0; i < auditKeys.length; i += 25) {
    const audits = await Promise.all(auditKeys.slice(i, i + 25).map(key => redis.lrange(key, 0, -1)));
    if (references(audits, id)) {
      reasons.push("sale / reconciliation audit history");
      break;
    }
  }
  if (reasons.length)
    throw new SalesError(
      "Cannot delete: this session has " +
        reasons.join("; ") +
        ". Business history is preserved.",
      409,
    );
  const result = await redis.eval<string[], string>(
    DELETE_EMPTY,
    [
      PL.session(id),
      PL.state(id),
      REAL_ACTIVE_KEY,
      KEYS.version,
      PL.binding(id),
      deletedSessionKey(id),
      "amoruh:live:sessions_index",
      presentationIndex,
      PL.sales(id),
      PL.sequence(id),
      sessionOrderSeqKey(id),
      Intake.inventoryTransactions,
      `amoruh:live:reconcile_cursor:${id}`,
    ],
    [
      id,
      JSON.stringify(session),
      String(version),
      JSON.stringify(transactions ?? null),
    ],
  );
  if (result === "NOT_FOUND")
    throw new SalesError("LIVE session not found.", 404);
  if (result !== "DELETED")
    throw new SalesError(
      "Session activity changed during safety checks. Nothing was deleted; refresh and retry.",
      409,
    );
  return { ok: true };
}
