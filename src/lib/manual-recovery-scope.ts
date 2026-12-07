// Pure scope/capability checks shared by History UI and server projections.
import type { LiveSession } from "./live-types";
import type { SaleRecord } from "./sales-analytics";
export const RECOVERY_NAME = "12/06(#129 SUN NIGHT)";
export const RECOVERY_ID = "dec6-129-manual-v1";
export const EXPECTED_PROVISIONAL_COUNT = 217;
export function isRecoveryDate(startedAt: string) {
  return (
    Number.isFinite(Date.parse(startedAt)) &&
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(startedAt)) === "2026-12-06"
  );
}
export function isRecoveredManualSession(
  session: LiveSession | null | undefined,
) {
  const r = session?.manualRecovery;
  return (
    !!session &&
    session.name === RECOVERY_NAME &&
    isRecoveryDate(session.startedAt) &&
    session.status === "ended" &&
    session.saleWorkflow === "manual" &&
    r?.id === RECOVERY_ID &&
    Array.isArray(r.saleIds) &&
    r.saleIds.length === EXPECTED_PROVISIONAL_COUNT &&
    new Set(r.saleIds).size === EXPECTED_PROVISIONAL_COUNT
  );
}
export function isRecoveredManualSale(
  session: LiveSession | null | undefined,
  sale: SaleRecord,
) {
  return (
    isRecoveredManualSession(session) &&
    sale.liveSessionId === session!.id &&
    sale.manualRecoveryId === RECOVERY_ID &&
    session!.manualRecovery!.saleIds.includes(sale.id) &&
    sale.provisional?.engine === "v1" &&
    sale.provisional.source === "manual"
  );
}
