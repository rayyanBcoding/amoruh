import { createHash } from "node:crypto";
import { redis, scanKeys } from "./kv";
import { PL } from "./provisional-live";
import { REAL_ACTIVE_KEY } from "./live-mode-guard";
import { commit, type Guard, type Write } from "./live-manual-recovery";
import { SalesError, saleKeyOf, type SaleRecord } from "./sales-analytics";
import type { LiveSession } from "./live-types";
import { tiktokKey } from "./tiktok/config";
import { K, type SessionLink, type RoomSessionLink } from "./tiktok/records";
import { tiktokRedis } from "./tiktok/store";

const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
const auditKey = (id: string) => `amoruh:live:room_unlink_audit:${id}`;
const namespace = "amoruh:live:room_unlink_idem";
interface LinkSnapshot {
  key: string;
  value: SessionLink | RoomSessionLink | null;
}
interface UnlinkJob {
  id: string;
  previewHash: string;
  requestHash: string;
  phase: "blocked" | "complete";
  at: string;
  operator: string;
  reason: string;
  rooms: string[];
  links: LinkSnapshot[];
  saleIds: string[];
}
export interface RoomBinding {
  roomId: string | null;
  unlink?: UnlinkJob;
}
export function roomUnlinkScope(session: LiveSession | null): boolean {
  if (!session || !Number.isFinite(Date.parse(session.startedAt))) return false;
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(session.startedAt));
  return (
    (/\#138(?!\d)/.test(session.name) && date === "2026-12-24") ||
    (/\#139(?!\d)/.test(session.name) && date === "2026-12-26")
  );
}
async function plan(sessionId: string) {
  const [session, binding, active, link] = await Promise.all([
    redis.get<LiveSession>(PL.session(sessionId)),
    redis.get<RoomBinding>(PL.binding(sessionId)),
    redis.get<string>(REAL_ACTIVE_KEY),
    tiktokRedis().get<SessionLink>(K.sessionLink(sessionId)),
  ]);
  if (session?.id !== sessionId || !roomUnlinkScope(session))
    throw new SalesError(
      "Unlink recovery is restricted to #138 (December 24) and #139 (December 26).",
      409,
    );
  // Read canonical records, including orphan records absent from the session index.
  const keys = (await scanKeys("amoruh:sales:*")).filter(
    (k) => !k.slice("amoruh:sales:".length).includes(":"),
  );
  const sales: SaleRecord[] = [];
  for (let i = 0; i < keys.length; i += 100)
    sales.push(
      ...(
        await redis.mget<(SaleRecord | null)[]>(...keys.slice(i, i + 100))
      ).filter((s): s is SaleRecord => !!s && s.liveSessionId === sessionId),
    );
  sales.sort((a, b) => a.id.localeCompare(b.id));
  const ids = await redis.zrange<string[]>(PL.sales(sessionId), 0, -1);
  const reserved = new Set(
    await redis.zrange<string[]>("amoruh:live:reserved_sales", 0, -1),
  );
  const rooms = [
    ...new Set(
      [binding?.roomId, ...(link?.roomIds ?? [])].filter(
        (r): r is string => !!r,
      ),
    ),
  ].sort();
  const links: LinkSnapshot[] = [
    { key: K.sessionLink(sessionId), value: link },
  ];
  const owners = await Promise.all(
    rooms.map(async (roomId) => {
      links.push({
        key: K.roomSession(roomId),
        value: await tiktokRedis().get<RoomSessionLink>(K.roomSession(roomId)),
      });
      return {
        key: tiktokKey(`live_commitment_room:${roomId}`),
        value: await redis.get<{ sessionId: string }>(
          tiktokKey(`live_commitment_room:${roomId}`),
        ),
      };
    }),
  );
  links.sort((a, b) => a.key.localeCompare(b.key));
  const issues: string[] = [];
  if (
    session!.status !== "ended" ||
    active === sessionId ||
    session!.saleWorkflow !== "provisional" ||
    session!.manualRecovery
  )
    issues.push("Only an ended, inactive provisional session can be unlinked.");
  if (
    !sales.length ||
    ids.length !== sales.length ||
    sales.some((s) => !ids.includes(s.id) || !reserved.has(s.id))
  )
    issues.push(
      "Sale/reservation indexes are incomplete; manual review required.",
    );
  if (
    sales.some(
      (s) =>
        s.status !== "provisional" ||
        s.provisional?.engine !== "v1" ||
        s.provisional.state !== "reserved" ||
        s.provisional.source !== "tiktok" ||
        s.manualRecoveryId ||
        s.provisional.orderId ||
        s.provisional.orderVersion !== undefined ||
        s.provisional.sourceUpdateTime !== undefined ||
        s.provisional.restockedAt,
    )
  )
    issues.push(
      "Some sales are settled or have TikTok settlement evidence. Unlink alone cannot reverse them; manual accounting review required.",
    );
  if (
    sales.some(
      (s) => s.provisional?.roomId && !rooms.includes(s.provisional.roomId),
    )
  )
    issues.push("A sale has a different room binding; review required.");
  if (
    sales.some(
      (s) =>
        !Number.isSafeInteger(s.saleVersion ?? 0) ||
        (s.saleVersion ?? 0) >= Number.MAX_SAFE_INTEGER,
    )
  )
    issues.push("Invalid sale version; review required.");
  const previewHash = hash({
    session,
    binding,
    active,
    sales,
    ids,
    rooms,
    links,
    owners,
  });
  return {
    session: session!,
    binding,
    active,
    sales,
    rooms,
    links,
    owners,
    issues,
    previewHash,
  };
}
export async function previewRoomUnlink(sessionId: string) {
  const p = await plan(sessionId);
  return {
    session: p.session,
    roomIds: p.rooms,
    previewHash: p.previewHash,
    issues: p.issues,
    entries: p.sales.length,
    provisional: p.sales.filter(
      (s) => s.status === "provisional" && s.provisional?.state === "reserved",
    ).length,
    settled: p.sales.filter(
      (s) => s.status !== "provisional" || s.provisional?.state !== "reserved",
    ).length,
    recovery: p.binding?.unlink
      ? {
          phase: p.binding.unlink.phase,
          previewHash: p.binding.unlink.previewHash,
          operator: p.binding.unlink.operator,
          reason: p.binding.unlink.reason,
        }
      : null,
  };
}
// A durable tombstone blocks auto-adoption FIRST. The TikTok database may be
// separate; its guarded cleanup is resumable and never touches orders/matches.
const CLEANUP = `
local previous=redis.call('GET',KEYS[1]);if previous then return 'REPLAY' end
local p=cjson.decode(ARGV[1])
local function equal(a,b)
 if type(a)~=type(b) then return false end
 if type(a)~='table' then return a==b end
 for k,v in pairs(a) do if not equal(v,b[k]) then return false end end
 for k,v in pairs(b) do if a[k]==nil then return false end end
 return true
end
for _,g in ipairs(p.guards) do
 local raw=redis.call('GET',KEYS[g.i]);local current=cjson.null
 if raw then local ok,v=pcall(cjson.decode,raw);if not ok then return 'CONFLICT' end;current=v end
 if not equal(current,g.value) then return 'CONFLICT' end
end
for _,w in ipairs(p.writes) do redis.call('SET',KEYS[w.i],w.value) end
for _,i in ipairs(p.deletes) do redis.call('DEL',KEYS[i]) end
redis.call('SET',KEYS[1],'done');return 'OK'
`;
async function cleanup(sessionId: string, job: UnlinkJob) {
  const keys = [tiktokKey(`unlink_cleanup:${job.id}`)];
  const index = (key: string) => {
    let i = keys.indexOf(key);
    if (i < 0) {
      i = keys.length;
      keys.push(key);
    }
    return i + 1;
  };
  const writes: { i: number; value: string }[] = [],
    deletes: number[] = [];
  for (const item of job.links) {
    if (!item.value) continue;
    if (item.key === K.sessionLink(sessionId))
      writes.push({
        i: index(item.key),
        value: JSON.stringify({
          ...item.value,
          roomIds: [],
          updatedAt: job.at,
        }),
      });
    else if (item.value.sessionId === sessionId) deletes.push(index(item.key));
  }
  const guards = job.links.map((g) => ({
    i: index(g.key),
    value: g.value ?? null,
  }));
  const result = await tiktokRedis().eval<string[], string>(CLEANUP, keys, [
    JSON.stringify({ guards, writes, deletes }),
  ]);
  if (result === "CONFLICT")
    throw new SalesError(
      "TikTok links changed during cleanup. Automatic reconciliation remains blocked; review before retrying.",
      409,
    );
}
export async function unlinkSessionRoom(input: {
  sessionId: string;
  previewHash: string;
  confirmationName: string;
  operator: string;
  reason: string;
}) {
  if (
    typeof input.sessionId !== "string" ||
    typeof input.previewHash !== "string" ||
    typeof input.operator !== "string" ||
    !input.operator.trim() ||
    input.operator.length > 100 ||
    typeof input.reason !== "string" ||
    !input.reason.trim() ||
    input.reason.length > 1000
  )
    throw new SalesError("Session, preview, operator and reason are required.");
  const requestHash = hash(input);
  let current = await redis.get<RoomBinding>(PL.binding(input.sessionId));
  let job: UnlinkJob;
  if (current?.unlink?.previewHash === input.previewHash) {
    job = current.unlink;
    if (job.requestHash !== requestHash)
      throw new SalesError(
        "Resume with the original operator/reason/confirmation.",
        409,
      );
    if (job.phase === "complete")
      return {
        unlinked: true,
        alreadyApplied: true,
        sessionId: input.sessionId,
      };
  } else {
    const p = await plan(input.sessionId);
    if (p.session.name !== input.confirmationName)
      throw new SalesError("Confirm the exact session name.");
    if (p.previewHash !== input.previewHash)
      throw new SalesError("Preview changed. Refresh before unlinking.", 409);
    if (p.issues.length) throw new SalesError(p.issues.join(" "), 409);
    if (p.binding?.unlink?.phase === "blocked")
      throw new SalesError("Resume the pending cleanup first.", 409);
    if (!p.rooms.length)
      return {
        unlinked: true,
        alreadyApplied: true,
        sessionId: input.sessionId,
      };
    job = {
      id: hash([input.sessionId, input.previewHash]),
      previewHash: input.previewHash,
      requestHash,
      phase: "blocked",
      at: new Date().toISOString(),
      operator: input.operator,
      reason: input.reason,
      rooms: p.rooms,
      links: p.links,
      saleIds: p.sales.map((s) => s.id),
    };
    const next: RoomBinding = { roomId: null, unlink: job };
    const guards: Guard[] = [
      { key: PL.session(input.sessionId), value: p.session },
      { key: PL.binding(input.sessionId), value: p.binding },
      { key: REAL_ACTIVE_KEY, value: p.active },
      ...p.owners,
      ...p.sales.map((s) => ({ key: saleKeyOf(s.id), value: s })),
    ];
    const writes: Write[] = [{ key: PL.binding(input.sessionId), value: next }];
    for (const owner of p.owners)
      if (owner.value?.sessionId === input.sessionId)
        writes.push({ key: owner.key, value: null });
    for (const sale of p.sales)
      if (sale.provisional!.roomId)
        writes.push({
          key: saleKeyOf(sale.id),
          value: {
            ...sale,
            saleVersion: (sale.saleVersion ?? 0) + 1,
            provisional: { ...sale.provisional!, roomId: null },
          },
        });
    await commit(
      job.id,
      requestHash,
      guards,
      writes,
      [
        {
          key: auditKey(input.sessionId),
          value: {
            action: "room_unlink_blocked",
            at: job.at,
            operator: input.operator,
            reason: input.reason,
            beforeBinding: p.binding,
            rooms: p.rooms,
            changedSaleRooms: p.sales
              .filter((s) => s.provisional!.roomId)
              .map((s) => ({
                id: s.id,
                version: s.saleVersion,
                roomId: s.provisional!.roomId,
              })),
            entries: p.sales.length,
          },
        },
      ],
      [],
      namespace,
    );
    current = await redis.get<RoomBinding>(PL.binding(input.sessionId));
    if (current?.unlink?.id !== job.id)
      throw new SalesError("Binding changed; refresh before retrying.", 409);
  }
  await cleanup(input.sessionId, job);
  const complete: RoomBinding = {
    roomId: null,
    unlink: { ...job, phase: "complete" },
  };
  await commit(
    `${job.id}_complete`,
    requestHash,
    [{ key: PL.binding(input.sessionId), value: current }],
    [
      { key: PL.binding(input.sessionId), value: complete },
      { key: `amoruh:live:reconcile_cursor:${input.sessionId}`, value: 0 },
    ],
    [
      {
        key: auditKey(input.sessionId),
        value: {
          action: "room_unlinked",
          at: new Date().toISOString(),
          operator: input.operator,
          reason: input.reason,
          rooms: job.rooms,
          entries: job.saleIds.length,
        },
      },
    ],
    [],
    namespace,
  );
  return {
    unlinked: true,
    sessionId: input.sessionId,
    entries: job.saleIds.length,
    roomIds: job.rooms,
  };
}
