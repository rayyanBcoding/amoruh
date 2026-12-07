import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_NAME, verifyAuthToken } from "@/lib/auth";
import { getRecentSessions, getSession } from "@/lib/live-db";
import { getSaleRecordById, SalesError } from "@/lib/sales-analytics";
import {
  bindSessionRoom,
  settleSale,
  type Settlement,
} from "@/lib/provisional-live";
import {
  reconciliationRows,
  reconcileSession,
} from "@/lib/tiktok/reconciliation";
import { getRoomsIndex } from "@/lib/tiktok/order-store";
import { broadcastStateChanged } from "@/lib/events";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "cache-control": "private, no-store" };
const auth = (r: NextRequest) =>
  verifyAuthToken(r.cookies.get(AUTH_COOKIE_NAME)?.value);
export async function GET(req: NextRequest) {
  if (!(await auth(req)))
    return NextResponse.json(
      { error: "Not authorized." },
      { status: 401, headers },
    );
  try {
    const sessionId = req.nextUrl.searchParams.get("sessionId");
    if (sessionId) {
      const session = await getSession(sessionId);
      if (session?.manualRecovery) return NextResponse.json({error:"Use /internal/live-manual-recovery for this recovered manual session."},{status:409,headers});
      if (!session?.saleWorkflow)
        return NextResponse.json(
          {
            error:
              "New workflow session required; legacy history is not backfilled.",
          },
          { status: 409, headers },
        );
      return NextResponse.json(
        { session, ...(await reconciliationRows(sessionId)) },
        { headers },
      );
    }
    return NextResponse.json(
      {
        sessions: (await getRecentSessions(100)).filter((s) => s.saleWorkflow),
        rooms: (await getRoomsIndex())?.rooms ?? [],
      },
      { headers },
    );
  } catch (e) {
    return NextResponse.json(
      {
        error:
          e instanceof Error ? e.message : "Could not load reconciliation.",
      },
      { status: 500, headers },
    );
  }
}
export async function POST(req: NextRequest) {
  if (!(await auth(req)))
    return NextResponse.json(
      { error: "Not authorized." },
      { status: 401, headers },
    );
  if (req.headers.get("origin") !== req.nextUrl.origin)
    return NextResponse.json(
      { error: "Same-origin request required." },
      { status: 403, headers },
    );
  try {
    const b = await req.json();
    const session =
      typeof b.sessionId === "string" ? await getSession(b.sessionId) : null;
    if (!session?.saleWorkflow)
      return NextResponse.json(
        { error: "New workflow session required." },
        { status: 409, headers },
      );
    let result: unknown;
    if (b.action === "bind" && typeof b.roomId === "string")
      result = await bindSessionRoom(session.id, b.roomId);
    else if (b.action === "reconcile") {
      const offset = b.offset ?? 0;
      if (!Number.isSafeInteger(offset) || offset < 0)
        throw new SalesError("Invalid reconciliation offset.");
      result = await reconcileSession(session.id, offset, 25);
    } else if (
      ["paid", "cancelled", "refunded", "returned", "restock"].includes(
        b.action,
      ) &&
      typeof b.saleId === "string"
    ) {
      const sale = await getSaleRecordById(b.saleId);
      if (sale?.liveSessionId !== session.id)
        throw new SalesError("Sale does not belong to this session.", 409);
      if (b.action === "restock" && b.restockable !== true)
        throw new SalesError("Explicit restockable confirmation required.");
      result = await settleSale(
        b.saleId,
        b.action as Settlement,
        { manual: true, reason: typeof b.reason === "string" ? b.reason : "" },
        "Operator reconciliation",
      );
    } else throw new SalesError("Unknown reconciliation action.");
    broadcastStateChanged("live-reconciliation");
    return NextResponse.json(result, { headers });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Reconciliation failed." },
      { status: e instanceof SalesError ? e.status : 409, headers },
    );
  }
}
