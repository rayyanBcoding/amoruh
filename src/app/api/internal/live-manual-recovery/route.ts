import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_NAME, verifyAuthToken } from "@/lib/auth";
import {
  previewManualRecovery,
  finalizeManualRecovery,
} from "@/lib/live-manual-recovery";
import { SalesError } from "@/lib/sales-analytics";
import { broadcastStateChanged } from "@/lib/events";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "cache-control": "private, no-store", vary: "Cookie" };
const auth = (r: NextRequest) =>
  verifyAuthToken(r.cookies.get(AUTH_COOKIE_NAME)?.value);
const failure = (e: unknown) =>
  NextResponse.json(
    {
      error:
        e instanceof SalesError
          ? e.message
          : "Could not verify recovery state. No partial conversion is applied; refresh and retry.",
    },
    { status: e instanceof SalesError ? e.status : 500, headers },
  );
export async function GET(req: NextRequest) {
  if (!(await auth(req)))
    return NextResponse.json(
      { error: "Not authorized." },
      { status: 401, headers },
    );
  try {
    return NextResponse.json(await previewManualRecovery(), { headers });
  } catch (e) {
    return failure(e);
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
    if (typeof b.operator !== "string" || typeof b.reason !== "string")
      throw new SalesError("Operator and reason are required.");
    let result;
    if (
      b.action === "finalize" &&
      typeof b.previewHash === "string" &&
      typeof b.confirmationName === "string"
    )
      result = await finalizeManualRecovery({
        previewHash: b.previewHash,
        confirmationName: b.confirmationName,
        operator: b.operator,
        reason: b.reason,
      });
    else throw new SalesError("Use LIVE History to edit or cancel converted sales.");
    broadcastStateChanged("manual-live-recovery");
    return NextResponse.json(result, { headers });
  } catch (e) {
    return failure(e);
  }
}
