import { NextRequest, NextResponse } from "next/server";
import { AUTH_COOKIE_NAME, verifyAuthToken } from "@/lib/auth";
import {
  correctProvisionalPrice,
  type ProvisionalPriceCorrection,
} from "@/lib/provisional-price-correction";
import { SalesError } from "@/lib/sales-analytics";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  if (!(await verifyAuthToken(req.cookies.get(AUTH_COOKIE_NAME)?.value)))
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
    const body = await req.json();
    const fields = [
      "sessionId",
      "saleId",
      "newPrice",
      "expectedVersion",
      "operator",
      "reason",
      "idempotencyKey",
    ];
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some((k) => !fields.includes(k))
    )
      throw new SalesError(
        "Price-only correction: product, quantity and payment/stock state cannot be changed.",
      );
    const sale = await correctProvisionalPrice(
      body as ProvisionalPriceCorrection,
    );
    return NextResponse.json({ sale }, { headers });
  } catch (e) {
    return NextResponse.json(
      {
        error:
          e instanceof SyntaxError
            ? "Invalid request body."
            : e instanceof Error
              ? e.message
              : "Could not correct price.",
      },
      {
        status:
          e instanceof SalesError
            ? e.status
            : e instanceof SyntaxError
              ? 400
              : 500,
        headers,
      },
    );
  }
}
