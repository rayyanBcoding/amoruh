"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Nav } from "@/components/Nav";
import type { Timeframe } from "@/lib/dashboard-db";
import type { DashboardApiResponse } from "@/app/api/dashboard/route";
import { InventorySummaryCards, LivePerformanceSummaryCards, PurchasingSummaryCards } from "@/components/dashboard/SummaryCards";
import { LastLivePanel } from "@/components/dashboard/LastLivePanel";
import { LivePerformanceOverTime } from "@/components/dashboard/LivePerformanceOverTime";
import { MostProfitableTable, TopSellersTable } from "@/components/dashboard/TopProductsSection";
import { InventoryAttention } from "@/components/dashboard/InventoryAttention";
import { ReorderIntelligencePanel } from "@/components/dashboard/ReorderIntelligencePanel";
import { RecentActivityFeed } from "@/components/dashboard/RecentActivityFeed";

// The analytics command center — everything here is read-only, derived
// live from Go Live's data (LiveSession/LivePresentation/SaleRecord) and
// the existing Product/Inventory/Purchasing/Pricing-Ordering data. See
// src/lib/dashboard-db.ts for the aggregation and src/app/api/dashboard/
// route.ts for the composite endpoint this page calls.
export default function DashboardPage() {
  const router = useRouter();
  const [timeframe, setTimeframe] = useState<Timeframe>("30d");
  const [data, setData] = useState<DashboardApiResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (tf: Timeframe) => {
    try {
      const res = await fetch(`/api/dashboard?timeframe=${tf}`, { cache: "no-store" });
      if (res.status === 401) {
        setData(null);
        setError("Your session ended. Sign in again to view the dashboard.");
        router.replace("/login?next=%2Fdashboard");
        return;
      }
      const payload = await res.json().catch(() => null);
      if (!res.ok) {
        setError(payload?.error ?? `Could not load dashboard data (HTTP ${res.status}). Please retry.`);
        return;
      }
      if (!payload) {
        setError("The dashboard returned an unreadable response. Please retry.");
        return;
      }
      setError(null);
      setData(payload);
    } catch {
      setError("Could not reach the dashboard. Check your connection and retry.");
    }
  }, [router]);

  useEffect(() => {
    // Deferred a tick — react-hooks/set-state-in-effect flags any direct
    // call, from an effect body, to a function that can set state;
    // queuing the call as a microtask keeps the load-on-timeframe-change
    // behavior working without that violation (same pattern used
    // elsewhere in this codebase, e.g. match-review/page.tsx).
    Promise.resolve().then(() => {
      void load(timeframe);
    });
  }, [load, timeframe]);

  return (
    <div className="min-h-screen">
      <Nav />
      <main className="mx-auto max-w-[1600px] space-y-6 px-6 py-6">
        <h1 className="font-display text-2xl font-extrabold text-ld-white lg:text-3xl">Dashboard</h1>

        {error && <div role="alert" className="rounded-xl border border-ld-red/40 bg-ld-red/10 px-4 py-3 text-sm font-medium text-ld-red">
          {error} <button type="button" onClick={() => void load(timeframe)} className="ml-3 font-bold underline">Retry</button>
        </div>}

        {!data ? (
          !error && <div className="flex min-h-[50vh] items-center justify-center">
            <p className="animate-pulse text-ld-muted">Loading dashboard…</p>
          </div>
        ) : (
          <>
            <div className="space-y-5">
              <InventorySummaryCards inventory={data.inventory} valuation={data.inventoryValuation} />
              <LivePerformanceSummaryCards stats={data.lastCompletedSession?.stats ?? null} />
              <PurchasingSummaryCards purchasing={data.purchasing} />
            </div>

            <LastLivePanel
              session={data.lastCompletedSession?.session ?? null}
              stats={data.lastCompletedSession?.stats ?? null}
              topProduct={data.lastCompletedSession?.topProduct ?? null}
              activeSession={data.activeSession}
            />

            <LivePerformanceOverTime timeframe={timeframe} onTimeframeChange={setTimeframe} sessions={data.sessionsInRange} />

            {/* What to reorder next — replaces the old Sell-Through based ranking. */}
            <ReorderIntelligencePanel />

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <TopSellersTable rows={data.topSellers} />
              <MostProfitableTable rows={data.mostProfitable} />
            </div>

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
              <InventoryAttention rows={data.lowStockItems} />
              <RecentActivityFeed items={data.recentActivity} />
            </div>
          </>
        )}
      </main>
    </div>
  );
}
