"use client";
import {isRecoveredManualSession} from "@/lib/manual-recovery-scope";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Nav } from "@/components/Nav";
import { BottleImage } from "@/components/BottleImage";
import { formatCurrency, formatDate, formatTime, timeAgo } from "@/lib/format";
import { OrderLedgerPanel } from "@/components/golive/OrderLedgerPanel";
import type { LivePresentation, LiveSession, LiveSessionStats } from "@/lib/live-types";
import type { SaleRecord } from "@/lib/sales-analytics";
import type { Product } from "@/lib/types";

interface SessionItem {
  presentation: LivePresentation;
  sale: SaleRecord | null;
  product: Product | null;
}

interface SessionDetail {
  session: LiveSession;
  stats: LiveSessionStats;
  items: SessionItem[];
}

function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function StatCard({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div className="glass-panel rounded-2xl p-4 text-center">
      <p className="text-[10px] font-bold uppercase tracking-widest text-ld-muted">{label}</p>
      <p className={`mt-1 font-display text-xl font-extrabold ${accent ?? "text-ld-white"}`}>{value}</p>
    </div>
  );
}

export default function LiveSessionSummaryPage() {
  const params = useParams<{ id: string }>();
  const [detail, setDetail] = useState<SessionDetail | null | "error">(null);

  const load = useCallback(async () => {
    try {
      const response=await fetch(`/api/live/session/${params.id}`,{cache:'no-store'});
      if(!response.ok)throw Error('Could not load LIVE');
      setDetail(await response.json());
    } catch {setDetail('error');}
  },[params.id]);
  useEffect(()=>{Promise.resolve().then(()=>void load());},[load]);

  return (
    <div className="min-h-screen">
      <Nav />
      <main className="mx-auto max-w-[1100px] px-6 py-6">
        {detail === null ? (
          <p className="text-ld-muted">Loading…</p>
        ) : detail === "error" ? (
          <div className="glass-panel rounded-2xl p-10 text-center text-ld-red">This Live Session could not be found.</div>
        ) : (
          <>
            <h1 className="mb-1 font-display text-2xl font-extrabold text-ld-white lg:text-3xl">{detail.session.name}</h1>
            <p className="mb-6 text-sm text-ld-muted">
              {formatDate(detail.session.startedAt)} · {formatTime(detail.session.startedAt)}
              {detail.session.endedAt && ` – ${formatTime(detail.session.endedAt)}`}
              {detail.session.status === "active" && " · still live"}
            </p>

            {detail.stats.provisionalRevenue !== undefined && <section aria-label="Provisional LIVE totals" className="mb-6 space-y-2">
              <p className="text-xs text-ld-amber">Pending TikTok confirmation — correcting a provisional price updates these totals.</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <StatCard label="Provisional Revenue" value={formatCurrency(detail.stats.provisionalRevenue)} accent="text-ld-green" />
                <StatCard label="Provisional Cost" value={formatCurrency(detail.stats.provisionalCostOfGoods ?? 0)} />
                <StatCard label="Provisional Gross Profit" value={detail.stats.provisionalGrossProfit != null ? formatCurrency(detail.stats.provisionalGrossProfit) : "—"} />
              </div>
              {!!detail.stats.provisionalOrdersMissingCost && <p className="text-xs text-ld-amber">Profit excludes {detail.stats.provisionalOrdersMissingCost} provisional order(s) with unknown frozen cost.</p>}
            </section>}

            <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
              <StatCard label="Duration" value={formatDuration(detail.stats.liveTimeMs)} />
              <StatCard label="Presented" value={String(detail.stats.productsPresented)} />
              <StatCard label="Units Sold" value={String(detail.stats.unitsSold)} />
              <StatCard label="No Sales" value={String(detail.stats.noSaleCount)} />
              <StatCard label={detail.stats.provisionalRevenue !== undefined ? "Confirmed Revenue" : detail.stats.enteredOrders !== undefined ? "GMV" : "Revenue"} value={formatCurrency(detail.stats.revenue)} accent="text-ld-green" />
              <StatCard
                label={detail.stats.provisionalRevenue !== undefined ? "Confirmed Gross Profit" : detail.stats.enteredOrders !== undefined ? "Gross Profit" : "Est. Profit"}
                value={
                  detail.stats.estimatedGrossProfit != null
                    ? `${formatCurrency(detail.stats.estimatedGrossProfit)}${detail.stats.ordersMissingCost ? "*" : ""}`
                    : "—"
                }
              />
            </div>

            {detail.stats.ordersMissingCost ? (
              <p className="mb-3 text-xs text-ld-amber">
                * Profit excludes {detail.stats.ordersMissingCost} order{detail.stats.ordersMissingCost === 1 ? "" : "s"} with no cost basis (products with no received-stock cost).
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <StatCard label="Avg Auction" value={detail.stats.averageAuction != null ? formatCurrency(detail.stats.averageAuction) : "—"} />
              <StatCard
                label="Avg Selling Price / Unit"
                value={detail.stats.averageSellingPricePerUnit != null ? formatCurrency(detail.stats.averageSellingPricePerUnit) : "—"}
              />
              <StatCard label="Highest Auction" value={detail.stats.highestAuction != null ? formatCurrency(detail.stats.highestAuction) : "—"} />
            </div>

            {detail.stats.enteredOrders !== undefined && (
              <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatCard label="Total Entered" value={String(detail.stats.enteredOrders)} />
                <StatCard label="Active Orders" value={String(detail.stats.activeOrders ?? 0)} />
                <StatCard label="Canceled" value={String(detail.stats.canceledOrders ?? 0)} />
                <StatCard label="Gross Margin" value={detail.stats.grossMargin != null ? `${(detail.stats.grossMargin * 100).toFixed(1)}%` : "—"} />
              </div>
            )}

            {isRecoveredManualSession(detail.session) && <p className="mb-4 rounded border border-ld-border p-3 text-sm text-ld-muted">Manual confirmed LIVE — select an order below to correct its price/product or cancel it. TikTok reconciliation is disabled.</p>}
            {!isRecoveredManualSession(detail.session) && <p className="mb-4 text-sm text-ld-muted">Select a sale to correct its selling price or fragrance. Changes update this LIVE’s totals and keep the original auction number and audit history.</p>}
            <div id="orders" className="mb-2 scroll-mt-6">
              <OrderLedgerPanel allowHistoricalCorrections allowProvisionalCancellation={detail.session.saleWorkflow === "provisional"} allowProvisionalPriceCorrection={detail.session.saleWorkflow === "provisional"} sessionId={detail.session.id} readOnly={detail.session.status !== "active" && !isRecoveredManualSession(detail.session)} onChanged={()=>void load()} />
            </div>

            <h2 className="mb-3 mt-8 font-display text-lg font-bold text-ld-white">Products Presented</h2>
            {detail.items.length === 0 ? (
              <p className="rounded-xl border border-dashed border-ld-border p-6 text-center text-sm text-ld-muted">
                Nothing was presented in this session.
              </p>
            ) : (
              <div className="space-y-2">
                {detail.items.map((item) => {
                  const label = item.product ? `${item.product.brand} ${item.product.name}` : item.presentation.sku;
                  const canceled = item.sale?.status === "canceled";
                  return (
                    <div
                      key={item.presentation.id}
                      className={`glass-panel flex items-center gap-3 rounded-xl p-3 ${canceled ? "opacity-60" : ""}`}
                    >
                      {item.product ? (
                        <BottleImage src={item.product.image} alt={label} color={item.product.color} glow={false} className="h-10 w-10 shrink-0" />
                      ) : (
                        <div className="h-10 w-10 shrink-0 rounded-lg bg-ld-border/30" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ld-white">{label}</p>
                        <p className="text-xs text-ld-muted">
                          {timeAgo(item.presentation.timestamp)}
                          {item.presentation.quantity > 1 && ` · Qty ${item.presentation.quantity}`}
                          {item.sale?.originalPrice != null && ` · corrected from ${formatCurrency(item.sale.originalPrice)}`}
                          {canceled && " · cancelled"}
                        </p>
                      </div>
                      {item.presentation.outcome === "sold" ? (
                        <p className={`shrink-0 text-sm font-bold ${canceled ? "text-ld-red line-through" : "text-ld-green"}`}>
                          {formatCurrency(item.sale?.price ?? 0)}
                        </p>
                      ) : (
                        <span className="shrink-0 rounded-full bg-ld-border/40 px-2 py-0.5 text-[10px] font-bold uppercase text-ld-muted">
                          No Sale
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
