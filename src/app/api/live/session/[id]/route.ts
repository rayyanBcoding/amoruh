import { NextResponse } from "next/server";
import { getProduct } from "@/lib/db";
import { getPresentationsForSession, getSession, getSessionStats } from "@/lib/live-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/live/session/{id} — full Session Summary view: identity,
// derived stats, and every presentation (sold/no-sale) with its resolved
// product + linked sale, for "view the complete list of Products
// Presented / Sales / No Sales / Corrections."
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await getSession(id);
    if (!session) {
      return NextResponse.json({ error: "Live Session not found." }, { status: 404 });
    }

    const [stats, views] = await Promise.all([getSessionStats(id), getPresentationsForSession(id, 5000)]);

    const productIds = Array.from(new Set(views.map((v) => v.presentation.productId)));
    const products = await Promise.all(productIds.map((pid) => getProduct(pid)));
    const productById = new Map(products.filter((p) => p !== null).map((p) => [p!.id, p!]));

    const items = views.map((v) => ({
      presentation: v.presentation,
      sale: v.sale,
      product: productById.get(v.presentation.productId) ?? null,
    }));

    return NextResponse.json({ session, stats, items });
  } catch (err) {
    return NextResponse.json(
      { error: `Could not load this Live Session: ${err instanceof Error ? err.message : String(err)}` },
      { status: 500 }
    );
  }
}

// Permanent cleanup is restricted to ended sessions without business activity.
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { AUTH_COOKIE_NAME, verifyAuthToken } = await import("@/lib/auth");
  const { NextRequest } = await import("next/server");
  const request = new NextRequest(req);
  const headers = { "cache-control": "private, no-store" };
  if (!await verifyAuthToken(request.cookies.get(AUTH_COOKIE_NAME)?.value)) return NextResponse.json({error:"Not authorized."},{status:401,headers});
  if (req.headers.get("origin") !== new URL(req.url).origin) return NextResponse.json({error:"Same-origin request required."},{status:403,headers});
  try {
    const {id}=await params;
    const {deleteEmptyLiveSession}=await import("@/lib/live-session-cleanup");
    const result=await deleteEmptyLiveSession(id);
    const {broadcastStateChanged}=await import("@/lib/events");
    broadcastStateChanged("live-session-deleted");
    return NextResponse.json(result,{headers});
  } catch(error) {
    const {SalesError}=await import("@/lib/sales-analytics");
    return NextResponse.json({error:error instanceof Error?error.message:"Could not verify session safety; nothing was deleted."},{status:error instanceof SalesError?error.status:500,headers});
  }
}
