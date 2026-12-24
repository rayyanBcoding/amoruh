"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { OrderDetail } from "@/lib/live-db";
import type { SaleAuditEvent } from "@/lib/sales-analytics";
import type { Product } from "@/lib/types";
import { Button } from "@/components/Button";
import { formatCurrency, formatDate, formatTime } from "@/lib/format";

function newKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `k_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function money(v: unknown): string {
  return typeof v === "number" ? formatCurrency(v) : "—";
}

/** One compact, human line per audit event, e.g. "price: $65 → $70". */
function describeEvent(e: SaleAuditEvent): string {
  const b = e.before ?? {};
  const a = e.after ?? {};
  switch (e.action) {
    case "created":
      return `Recorded — ${money(a.price)} × ${a.quantity ?? 1}`;
    case "price_changed":
      return `price: ${money(b.price)} → ${money(a.price)}${e.reason ? ". " + e.reason : ""}`;
    case "quantity_changed":
      return `quantity: ${b.quantity} → ${a.quantity}`;
    case "product_changed":
      return `product: ${b.name ?? b.sku} → ${a.name ?? a.sku} (cost ${money(b.landedCostAtSale)} → ${money(a.landedCostAtSale)}); price ${money(b.price)} → ${money(a.price)}. ${e.reason ?? ""}`;
    case "canceled":
      return e.before?.provisional ? `Cancelled — actual reservation released. ${e.reason ?? ""}` : "Canceled — inventory restored";
    case "finalized_manual":
      return `Reservation finalized manually — no additional stock deduction. ${e.reason ?? ""}`;
    case "manual_recovery_edit":
      return `Manual correction: ${b.sku} → ${a.sku}; ${money(b.price)} → ${money(a.price)}. ${e.reason ?? ""}`;
    case "manual_recovery_cancel":
      return `Canceled — actual committed stock restored. ${e.reason ?? ""}`;
    case "restored":
      return "Restored — inventory decremented again";
    default:
      return e.action;
  }
}

const ACTION_LABEL: Record<SaleAuditEvent["action"], string> = {
  created: "Created",
  price_changed: "Price changed",
  quantity_changed: "Quantity changed",
  product_changed: "Product changed",
  canceled: "Canceled",
  restored: "Restored",
  finalized_manual: "Finalized as manual",
  manual_recovery_edit: "Manual recovery correction",
  manual_recovery_cancel: "Manual recovery cancellation",
};

interface OrderDetailModalProps {
  saleId: string;
  readOnly?: boolean;
  allowHistoricalCorrections?: boolean;
  allowProvisionalPriceCorrection?: boolean;
  allowProvisionalCancellation?: boolean;
  onClose: () => void;
  onChanged: () => void;
}

export function OrderDetailModal({ saleId, readOnly = false, allowHistoricalCorrections = false, allowProvisionalPriceCorrection = false, allowProvisionalCancellation = false, onClose, onChanged }: OrderDetailModalProps) {
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [price, setPrice] = useState("");
  const [quantity, setQuantity] = useState("");
  const [newProduct, setNewProduct] = useState<Product | null>(null);
  const [products, setProducts] = useState<Product[] | null>(null);
  const [productQuery, setProductQuery] = useState("");
  const [confirm, setConfirm] = useState<"cancel" | "restore" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [operator,setOperator]=useState('');
  const [reason,setReason]=useState('');
  const [stockConfirmed,setStockConfirmed]=useState(false);
  const actionKey = useRef<string>(newKey());
  const cancelKey = useRef<string>(newKey());
  const [provisionalCancelOpen,setProvisionalCancelOpen]=useState(false);
  const [cancelReason,setCancelReason]=useState("Failed payment");
  const [cancelStockConfirmed,setCancelStockConfirmed]=useState(false);

  const load = async () => {
    try {
      const res = await fetch(`/api/live/orders/${saleId}`, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLoadError(body?.error ?? "Could not load this order.");
        return;
      }
      const d = body as OrderDetail;
      setDetail(d);
      setPrice(String(d.row.sale.price));
      setQuantity(String(d.row.sale.quantity));
      setNewProduct(null);
      setProductQuery("");
      setReason(d.historyEditEligible ? "Correct LIVE sale" : d.provisionalPriceEditable ? "Correct mistyped winning price" : "");setStockConfirmed(false);
      setProvisionalCancelOpen(false);setCancelStockConfirmed(false);
      if (d.historyEditEligible || d.provisionalPriceEditable || d.provisionalCancelEditable) setOperator(d.session?.operator ?? "");
    } catch {
      setLoadError("Network error.");
    }
  };

  useEffect(() => {
    // deferred a tick — react-hooks/set-state-in-effect flags a direct call
    Promise.resolve().then(() => void load());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saleId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sale = detail?.row.sale;
  const editable = Boolean(detail?.editable) && !readOnly;
  const active = detail?.row.status === "active";
  const historyEdit = Boolean(detail?.historyEditEligible) && (!readOnly || allowHistoricalCorrections);
  const priceOnly = !historyEdit && Boolean(detail?.provisionalPriceEditable) && (!readOnly || allowProvisionalPriceCorrection);
  const canCancelProvisional = Boolean(detail?.provisionalCancelEditable) && (!readOnly || allowProvisionalCancellation);
  const priceValue = Number(price);
  const validPrice = price.trim() !== "" && Number.isFinite(priceValue) && priceValue >= 0 && Number.isSafeInteger(Math.round(priceValue * 100)) && Math.abs(Math.round(priceValue * 100) - priceValue * 100) < 1e-8;
  const recovery = detail?.correctionMode === 'manual_recovery';
  const recoveryReady = !(recovery || historyEdit) || (!!operator.trim() && !!reason.trim());

  const ensureProducts = async () => {
    if (products) return;
    try {
      const res = await fetch("/api/products");
      const data = await res.json();
      setProducts(Array.isArray(data) ? data : []);
    } catch {
      setProducts([]);
    }
  };

  const matches = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    if (!q || !products) return [];
    return products
      .filter(p => p.id !== sale?.productId && p.status !== "archived" && p.inventory >= (sale?.quantity ?? 1))
      .filter((p) => `${p.brand} ${p.name} ${p.size}`.toLowerCase().includes(q) || (p.sku ?? "").toLowerCase().includes(q) || (p.barcode ?? "").toLowerCase().includes(q))
      .slice(0, 6);
  }, [products, productQuery, sale]);

  const changes = useMemo(() => {
    if (!sale) return {};
    const out: { newPrice?: number; newQuantity?: number; newProductId?: string } = {};
    const p = Number(price);
    const q = Number(quantity);
    if (Number.isFinite(p) && price.trim() !== "" && p !== sale.price) out.newPrice = p;
    if (!recovery && !historyEdit && Number.isFinite(q) && quantity.trim() !== "" && q !== sale.quantity) out.newQuantity = q;
    if (newProduct && newProduct.id !== sale.productId) out.newProductId = newProduct.id;
    return out;
  }, [sale, price, quantity, newProduct, recovery, historyEdit]);
  const hasChanges = Object.keys(changes).length > 0;

  const run = async (url: string, body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(historyEdit && url === "/api/live/edit-sale" ? "/api/live/history-edit" : url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ saleId, ...body, ...(historyEdit && url === "/api/live/edit-sale" ? {sessionId:detail!.session!.id,operator,reason,expectedVersion:sale!.saleVersion ?? 0,stockCorrectionConfirmed:stockConfirmed} : priceOnly ? {sessionId:detail!.session!.id,operator,reason,expectedVersion:sale!.saleVersion} : recovery ? {operator,reason,expectedVersion:sale!.saleVersion,stockCorrectionConfirmed:stockConfirmed} : {}), idempotencyKey: actionKey.current }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(payload?.error ?? `Request failed (${res.status}).`);
        return;
      }
      actionKey.current = newKey(); // success: the next action is a new action
      setConfirm(null);
      await load();
      onChanged();
    } catch {
      setError("Network error — nothing was changed that you can't retry safely.");
    } finally {
      setBusy(false);
    }
  };

  const cancelProvisional = async () => {
    if (!detail?.session || !sale || busy || !cancelStockConfirmed || !operator.trim() || !cancelReason.trim()) return;
    setBusy(true);setError(null);
    try {
      const response = await fetch("/api/live/provisional-cancel",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({sessionId:detail.session.id,saleId:sale.id,expectedVersion:sale.saleVersion,operator,reason:cancelReason,stockRestorationConfirmed:cancelStockConfirmed,idempotencyKey:cancelKey.current})});
      const body=await response.json().catch(()=>({}));
      if(!response.ok){setError(body.error ?? "Could not cancel this sale.");return;}
      cancelKey.current=newKey();await load();onChanged();
    } catch {setError("Network error — retry this same cancellation safely.");} finally {setBusy(false);}
  };

  const title = detail?.row.product ? `${detail.row.product.brand} ${detail.row.product.name}`.trim() : sale?.sku ?? "";
  const f = detail?.row.financials;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="glass-panel max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl p-6" onClick={(e) => e.stopPropagation()}>
        {loadError ? (
          <p className="text-sm font-medium text-ld-red">{loadError}</p>
        ) : !detail || !sale ? (
          <p className="animate-pulse text-ld-muted">Loading order…</p>
        ) : (
          <>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-widest text-ld-muted">
                  LIVE Order {sale.liveOrderNumber != null ? `#${sale.liveOrderNumber}` : "(no number — recorded before order numbers)"}
                </p>
                <h2 className="mt-1 text-lg font-semibold text-ld-white">{title}</h2>
                <p className="text-xs text-ld-muted">
                  {formatDate(sale.soldAt)} · {formatTime(sale.soldAt)} · SKU {sale.sku}
                  {detail.session && ` · ${detail.session.name}`}
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-bold uppercase ${
                  active ? "bg-ld-green/15 text-ld-green" : detail.row.status === "provisional" ? "bg-ld-amber/15 text-ld-amber" : "bg-ld-red/15 text-ld-red"
                }`}
              >
                {active ? "Active" : detail.row.status}
              </span>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ["Price", formatCurrency(sale.price)],
                ["Quantity", String(sale.quantity)],
                ["Unit cost", f?.unitCost != null ? formatCurrency(f.unitCost) : "—"],
                ["Total cost", f?.totalCost != null ? formatCurrency(f.totalCost) : "—"],
                ["Profit", f?.profit != null ? formatCurrency(f.profit) : "—"],
                ["Margin", f?.margin != null ? `${(f.margin * 100).toFixed(1)}%` : "—"],
              ].map(([label, value]) => (
                <div key={label} className="rounded-xl border border-ld-border bg-ld-bg-elevated p-3 text-center">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-ld-muted">{label}</p>
                  <p className="mt-0.5 font-display text-base font-extrabold text-ld-white">{value}</p>
                </div>
              ))}
            </div>
            {f?.unitCost == null && (
              <p className="mt-2 text-xs text-ld-muted">No cost basis was recorded for this product when it sold, so profit can&apos;t be calculated.</p>
            )}

            {priceOnly && !provisionalCancelOpen && <form aria-label="Correct provisional price" className="mt-4 space-y-3 rounded-xl border border-ld-border p-4" onSubmit={e=>{e.preventDefault();if(validPrice && priceValue!==sale.price && operator.trim() && reason.trim())void run("/api/live/provisional-price",{newPrice:priceValue});}}>
              <p className="text-sm font-semibold text-ld-white">Correct provisional selling price</p>
              <p className="text-xs text-ld-muted">Updates provisional revenue and gross profit only. Stock, reserved quantity, frozen cost and auction #{sale.liveOrderNumber ?? ""} stay unchanged. Still pending TikTok confirmation.</p>
              <label className="block text-xs text-ld-muted">Selling price {sale.quantity>1?"(total for all units)":""}<input aria-label="Corrected provisional total price" value={price} onChange={e=>setPrice(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border border-ld-border bg-ld-bg-elevated p-2 text-sm text-ld-white"/></label>
              <label className="block text-xs text-ld-muted">Operator<input aria-label="Price correction operator" maxLength={100} value={operator} onChange={e=>setOperator(e.target.value)} className="mt-1 w-full rounded-lg border border-ld-border bg-ld-bg-elevated p-2 text-ld-white"/></label>
              <label className="block text-xs text-ld-muted">Reason<input aria-label="Price correction reason" maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)} className="mt-1 w-full rounded-lg border border-ld-border bg-ld-bg-elevated p-2 text-ld-white"/></label>
              <p className="text-xs text-ld-muted">New provisional gross profit: {validPrice && f?.totalCost != null ? formatCurrency(priceValue-f.totalCost) : "— (cost unavailable or price invalid)"}</p>
              {error&&<p role="alert" className="text-sm text-ld-red">{error}</p>}
              <Button type="submit" variant="cyan" size="md" disabled={busy||!validPrice||priceValue===sale.price||!operator.trim()||!reason.trim()}>{busy?"Updating…":"Update price"}</Button>
            </form>}
            {canCancelProvisional && <section className="mt-4 rounded-xl border border-ld-border p-4" aria-label="Provisional cancellation">
              {!provisionalCancelOpen ? <Button variant="danger" size="md" disabled={busy} onClick={()=>{setError(null);setProvisionalCancelOpen(true);}}>Cancel sale</Button> : <div className="space-y-3" role="group" aria-label="Confirm provisional cancellation">
                <p className="text-sm font-semibold text-ld-white">Cancel auction #{sale.liveOrderNumber ?? ""} — {title}?</p>
                <p className="text-xs text-ld-muted">Remove {formatCurrency(sale.price)} and its profit from provisional totals. Release exactly {sale.provisional?.committedQuantity ?? 0} committed unit(s) once. The sale and its original auction number remain in history.</p>
                <label className="block text-xs text-ld-muted">Operator<input aria-label="Cancellation operator" maxLength={100} value={operator} onChange={e=>setOperator(e.target.value)} className="mt-1 w-full rounded border border-ld-border bg-ld-bg-elevated p-2 text-ld-white"/></label>
                <label className="block text-xs text-ld-muted">Reason<input aria-label="Cancellation reason" maxLength={1000} value={cancelReason} onChange={e=>setCancelReason(e.target.value)} className="mt-1 w-full rounded border border-ld-border bg-ld-bg-elevated p-2 text-ld-white"/></label>
                <label className="block text-xs text-ld-muted"><input aria-label="Confirm reservation release" type="checkbox" checked={cancelStockConfirmed} onChange={e=>setCancelStockConfirmed(e.target.checked)}/> I verified payment failed/the order was cancelled, and the committed units were not shipped or are physically in hand and sellable.</label>
                {error&&<p role="alert" className="text-sm text-ld-red">{error}</p>}
                <div className="flex gap-2"><Button variant="danger" size="md" disabled={busy||!operator.trim()||!cancelReason.trim()||!cancelStockConfirmed} onClick={()=>void cancelProvisional()}>{busy?"Cancelling…":"Confirm cancellation"}</Button><Button variant="ghost" size="md" disabled={busy} onClick={()=>{setProvisionalCancelOpen(false);setCancelStockConfirmed(false);setError(null);}}>Back</Button></div>
              </div>}
            </section>}
            {sale.provisional && sale.status === "completed" && !recovery && <p className="mt-3 text-xs text-ld-muted">Payment is already confirmed. Use reconciliation refund/return review; cancelling a paid order must not automatically return shipped stock.</p>}
            {!editable && !historyEdit && !priceOnly && !canCancelProvisional && (
              <p className="mt-4 rounded-lg border border-ld-border bg-ld-bg-elevated px-3 py-2 text-xs text-ld-muted">
                {sale.provisional?.state === "released" && sale.status === "canceled" ? "Cancelled sale retained for audit; its actual reservation was released once. No restore action is available here." : recovery && !active ? "Cancelled order retained for audit; its committed stock was already restored." : detail.editable === false && detail.session?.status === "ended" ? "This Live has ended — its orders are read-only." : "Read-only."}
              </p>
            )}

            {((editable && recovery) || historyEdit) && <section className="mt-4 space-y-2 rounded-xl border border-ld-border p-3 text-xs text-ld-muted">
              <p>Price edits update revenue and profit without moving stock. Product corrections restore only the original commitment and consume the replacement using FIFO. Quantity, auction number and payment status stay unchanged.</p>
              <label className="block">Operator<input aria-label="Correction operator" value={operator} onChange={e=>setOperator(e.target.value)} className="mt-1 w-full rounded border border-ld-border bg-ld-bg-elevated p-2 text-ld-white"/></label>
              <label className="block">Reason<textarea aria-label="Correction reason" maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)} className="mt-1 w-full rounded border border-ld-border bg-ld-bg-elevated p-2 text-ld-white"/></label>
              <label className="block"><input aria-label="Confirm committed stock restoration" type="checkbox" checked={stockConfirmed} onChange={e=>setStockConfirmed(e.target.checked)}/> For product changes or cancellation, I verified that the original committed units were not sold/shipped, or are in hand and sellable.</label>
            </section>}
            {((editable && active) || historyEdit) && (
              <form
                className="mt-5 space-y-3 rounded-xl border border-ld-border p-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (hasChanges && validPrice && recoveryReady && (!(historyEdit || recovery) || !changes.newProductId || stockConfirmed)) void run("/api/live/edit-sale", changes);
                }}
              >
                <p className="text-xs font-bold uppercase tracking-widest text-ld-muted">Edit order</p>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block text-xs font-semibold text-ld-muted">
                    Selling price {sale.quantity > 1 || Number(quantity) > 1 ? "(total)" : ""}
                    <input
                      value={price}
                      onChange={(e) => setPrice(e.target.value)}
                      inputMode="decimal"
                      className="mt-1 w-full rounded-lg border border-ld-border bg-ld-bg-elevated px-3 py-2 text-sm text-ld-white outline-none focus:border-ld-purple"
                    />
                  </label>
                  <label className="block text-xs font-semibold text-ld-muted">
                    Quantity
                    <input
                      value={quantity}
                      disabled={recovery || historyEdit}
                      onChange={(e) => setQuantity(e.target.value)}
                      inputMode="numeric"
                      className="mt-1 w-full rounded-lg border border-ld-border bg-ld-bg-elevated px-3 py-2 text-sm text-ld-white outline-none focus:border-ld-purple"
                    />
                  </label>
                </div>
                <div>
                  <p className="text-xs font-semibold text-ld-muted">Product</p>
                  {newProduct ? (
                    <div className="mt-1 flex items-center justify-between rounded-lg border border-ld-amber/50 bg-ld-amber/10 px-3 py-2 text-sm text-ld-white">
                      <span>
                        Change to <strong>{newProduct.brand} {newProduct.name}</strong> {newProduct.size}
                        <span className="block text-[11px] text-ld-muted">
                          Only the original committed quantity returns to stock. The replacement is consumed once with a new FIFO cost; profit is recalculated.
                        </span>
                      </span>
                      <button type="button" onClick={() => setNewProduct(null)} className="text-xs font-semibold text-ld-muted hover:text-ld-white">
                        Undo
                      </button>
                    </div>
                  ) : (
                    <>
                      <input
                        value={productQuery}
                        onFocus={() => void ensureProducts()}
                        onChange={(e) => {
                          void ensureProducts();
                          setProductQuery(e.target.value);
                        }}
                        placeholder="Change product — search name, SKU or barcode"
                        className="mt-1 w-full rounded-lg border border-ld-border bg-ld-bg-elevated px-3 py-2 text-sm text-ld-white outline-none focus:border-ld-purple"
                      />
                      {matches.length > 0 && (
                        <div className="mt-1 overflow-hidden rounded-lg border border-ld-border">
                          {matches.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                setNewProduct(p);
                                setProductQuery("");
                              }}
                              className="flex w-full items-center justify-between px-3 py-2 text-left text-sm text-ld-white hover:bg-ld-bg-elevated"
                            >
                              <span>
                                {p.brand} {p.name} <span className="block text-xs text-ld-muted">{p.concentration} · {p.size} · {p.condition} · {p.sku || p.barcode}</span>
                              </span>
                              <span className="text-xs text-ld-muted">available {p.inventory}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
                {error && <p className="text-sm font-medium text-ld-red">{error}</p>}
                <div className="flex items-center gap-2">
                  <Button type="submit" variant="cyan" size="md" disabled={busy || !hasChanges || !validPrice || !recoveryReady || ((recovery || historyEdit) && !!changes.newProductId && !stockConfirmed)}>
                    {busy && !confirm ? "Saving…" : "Save changes"}
                  </Button>
                  {!hasChanges && <span className="text-xs text-ld-muted">Change a value to save.</span>}
                </div>
              </form>
            )}

            {editable && (
              <div className="mt-4">
                {confirm === null ? (
                  active ? (
                    <Button variant="danger" size="md" onClick={() => setConfirm("cancel")} disabled={busy}>
                      Cancel order
                    </Button>
                  ) : (
                    <Button variant="cyan" size="md" onClick={() => setConfirm("restore")} disabled={busy}>
                      Restore order
                    </Button>
                  )
                ) : (
                  <div className="rounded-xl border border-ld-amber/50 bg-ld-amber/10 p-4">
                    <p className="text-sm font-semibold text-ld-white">
                      {confirm === "cancel"
                        ? recovery ? `Cancel order #${sale.liveOrderNumber ?? ""}? Restore only ${sale.provisional?.committedQuantity ?? 0} actually committed unit(s) once and remove its revenue/profit. Keep its record and audit; do not renumber later entries.` : `Cancel order #${sale.liveOrderNumber ?? ""}? Its stock goes back to inventory and it stops counting toward this Live's totals. You can restore it afterwards.`
                        : `Restore order #${sale.liveOrderNumber ?? ""}? It becomes active again under the same number and its stock is taken out of inventory again.`}
                    </p>
                    {error && <p className="mt-2 text-sm font-medium text-ld-red">{error}</p>}
                    <div className="mt-3 flex gap-2">
                      <Button
                        variant={confirm === "cancel" ? "danger" : "cyan"}
                        size="md"
                        disabled={busy || !recoveryReady || (recovery && !stockConfirmed)}
                        onClick={() => void run(confirm === "cancel" ? "/api/live/cancel-sale" : "/api/live/restore-sale", {})}
                      >
                        {busy ? "Working…" : confirm === "cancel" ? "Yes, cancel order" : "Yes, restore order"}
                      </Button>
                      <Button
                        variant="ghost"
                        size="md"
                        disabled={busy}
                        onClick={() => {
                          setConfirm(null);
                          setError(null);
                        }}
                      >
                        Back
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="mt-6">
              <p className="mb-2 text-xs font-bold uppercase tracking-widest text-ld-muted">History</p>
              {detail.audit.length === 0 ? (
                <p className="text-xs text-ld-muted">No recorded changes (this order predates the audit trail).</p>
              ) : (
                <ol className="space-y-2 border-l border-ld-border pl-4">
                  {detail.audit.map((e) => (
                    <li key={e.id} className="relative">
                      <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-ld-purple" />
                      <p className="text-sm font-semibold text-ld-white">
                        {ACTION_LABEL[e.action] ?? e.action}
                        <span className="ml-2 text-xs font-normal text-ld-muted">
                          {formatDate(e.at)} · {formatTime(e.at)} · {e.operator}
                        </span>
                      </p>
                      <p className="text-xs text-ld-muted">{describeEvent(e)}</p>
                    </li>
                  ))}
                </ol>
              )}
            </div>

            <div className="mt-6 flex justify-end">
              <Button variant="ghost" size="md" onClick={onClose}>
                Close
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
