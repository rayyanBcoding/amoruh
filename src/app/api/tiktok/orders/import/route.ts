import { reconcileImportedRooms } from "@/lib/tiktok/reconciliation";
import { NextResponse, type NextRequest } from "next/server";
import { TikTokApiError } from "@/lib/tiktok/errors";
import { importRecentOrders } from "@/lib/tiktok/import-recent";
import { ImportInProgressError } from "@/lib/tiktok/order-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/tiktok/orders/import  { "window": 100 }
// MANUAL, one-shot import of the most recent orders (max 100) into the TikTok record
// store. Read-only toward TikTok. Afterwards, linked new-workflow sales reconcile
// in bounded batches; legacy sales are untouched. One source window, not a backfill.
// Reconciliation is idempotent. Behind the passcode gate.
const noStore = { "cache-control": "no-store" };

export async function POST(req: NextRequest) {
  if(req.headers.get("origin")!==new URL(req.url).origin)return NextResponse.json({error:"Same-origin request required."},{status:403,headers:noStore});
  try {
    const body = await req.json().catch(() => ({}));
    const summary = await importRecentOrders(Number(body?.window ?? 100));
    const reconciliation=await reconcileImportedRooms(summary.roomsTouched);
    return NextResponse.json({...summary,reconciliation}, { headers: noStore });
  } catch (err) {
    if (err instanceof ImportInProgressError) return NextResponse.json({ error: err.message }, { status: 409, headers: noStore });
    const detail = err instanceof TikTokApiError ? err.describe() : err instanceof Error ? err.message : "Unexpected error.";
    return NextResponse.json({ error: detail }, { status: 502, headers: noStore });
  }
}
