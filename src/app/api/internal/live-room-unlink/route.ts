import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_NAME, verifyAuthToken } from "@/lib/auth";
import { SalesError } from "@/lib/sales-analytics";
import { previewRoomUnlink, unlinkSessionRoom } from "@/lib/live-room-unlink";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const headers = { "cache-control": "private, no-store" };
const auth = (r: NextRequest) =>
  verifyAuthToken(r.cookies.get(AUTH_COOKIE_NAME)?.value);
const failure = (e: unknown) =>
  NextResponse.json(
    {
      error:
        e instanceof Error
          ? e.message
          : "Unlink failed; refresh/resume safely.",
    },
    {
      status:
        e instanceof SalesError
          ? e.status
          : e instanceof SyntaxError
            ? 400
            : 409,
      headers,
    },
  );
export async function GET(req: NextRequest) {
  if (!(await auth(req)))
    return NextResponse.json(
      { error: "Not authorized." },
      { status: 401, headers },
    );
  try {
    return NextResponse.json(
      await previewRoomUnlink(req.nextUrl.searchParams.get("sessionId") ?? ""),
      { headers },
    );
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
    if (
      !b ||
      typeof b !== "object" ||
      Array.isArray(b) ||
      Object.keys(b).some(
        (k) =>
          ![
            "sessionId",
            "previewHash",
            "confirmationName",
            "operator",
            "reason",
          ].includes(k),
      )
    )
      throw new SalesError("Only the reviewed room unlink fields are allowed.");
    return NextResponse.json(await unlinkSessionRoom(b), { headers });
  } catch (e) {
    return failure(e);
  }
}
