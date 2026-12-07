import { NextRequest } from "next/server";
import { AUTH_COOKIE_NAME, verifyAuthToken } from "./auth";
import { getSaleRecordById, SalesError } from "./sales-analytics";
// Extra HTTP guards for the newly exposed historical exception. Ordinary
// requests retain their existing site-wide proxy and legacy write guards.
export async function assertRecoveredSaleRequest(
  req: Request,
  saleId: string,
  operator: unknown,
) {
  if (!(await getSaleRecordById(saleId))?.manualRecoveryId) return;
  const request = new NextRequest(req.url, { headers: req.headers });
  if (!(await verifyAuthToken(request.cookies.get(AUTH_COOKIE_NAME)?.value)))
    throw new SalesError("Not authorized.", 401);
  if (request.headers.get("origin") !== request.nextUrl.origin)
    throw new SalesError("Same-origin request required.", 403);
  if (typeof operator !== "string" || !operator.trim())
    throw new SalesError(
      "Enter an operator name for this historical correction.",
    );
}
