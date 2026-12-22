// Offline postcondition checks only. Call with isolated before/after snapshots.
// This deliberately handles only the narrow case of one wholly erroneous,
// unsold receipt, optionally alongside metadata edits on the same order.
import assert from "node:assert/strict";
import type { Product } from "../src/lib/types";
import type { InventoryTransaction, InventoryLot, PurchaseOrder, PurchaseOrderLine, ReceivingEvent } from "../src/lib/intake-types";
import { getLiveNotesView, liveNotesError } from "../src/lib/live-notes";
import { retailPriceView } from "../src/lib/retail-reference";

export interface Snapshot {
  orders: PurchaseOrder[];
  lines: PurchaseOrderLine[];
  events: ReceivingEvent[];
  lots: InventoryLot[];
  products: Product[];
  transactions: InventoryTransaction[];
}

export function checkCorrection(before: Snapshot, after: Snapshot, receiptTransactionId: string) {
  for (const key of ["orders", "lines", "events", "lots"] as const)
    assert.deepEqual(after[key], before[key], key + " history changed");
  const receipts = before.transactions.filter(t => t.id === receiptTransactionId);
  assert.equal(receipts.length, 1);
  const receipt = receipts[0];
  const { poId, poLineId, productId, lotId, receivingEventId, quantityDelta: units } = receipt;
  assert.ok(poId && poLineId && receivingEventId && receipt.reason === "po_receiving");
  assert.ok(Number.isSafeInteger(units) && units > 0);
  assert.equal(before.transactions.filter(t => t.lotId === lotId || t.productId === productId).length, 1);
  assert.ok(before.orders.some(o => o.id === poId && o.status === "received"));
  const line = before.lines.find(l => l.id === poLineId);
  assert.ok(line && line.poId === poId && line.productId === productId && line.receivedQty === units);
  assert.ok(before.lots.some(l => l.id === lotId && l.productId === productId &&
    l.poLineId === poLineId && l.poId === poId && l.receivedQuantity === units));
  assert.ok(before.events.some(e => e.id === receivingEventId && e.type === "received" &&
    e.poId === poId && e.poLineId === poLineId && e.productId === productId && e.actualQty === units));

  assert.deepEqual(after.transactions.slice(0, -1), before.transactions);
  const adjustment = after.transactions.at(-1)!;
  assert.ok(adjustment.id && !before.transactions.some(t => t.id === adjustment.id));
  assert.ok(adjustment.reason === "manual_adjustment" && adjustment.saleId === null &&
    adjustment.quantityDelta === -units && adjustment.receivingEventId === receivingEventId &&
    adjustment.poId === poId && adjustment.poLineId === poLineId &&
    adjustment.productId === productId && adjustment.lotId === lotId);

  const scope = new Set(before.lines.filter(l => l.poId === poId).map(l => l.productId));
  const targets = before.products.filter(p => p.id === productId);
  assert.equal(targets.length, 1);
  assert.ok(targets[0].barcode === line.upc && targets[0].inventory === units);
  assert.equal(after.products.length, before.products.length);
  before.products.forEach((p, index) => {
    const next = after.products[index];
    if (!scope.has(p.id)) return assert.deepEqual(next, p);
    const expected = { ...p, inventory: p.id === productId ? 0 : p.inventory };
    if (next.liveNotes && (!p.liveNotes || p.liveNotes.source === "ai_draft"))
      expected.liveNotes = next.liveNotes;
    const r = p.retailReference;
    if (next.retailReference && (!r || (!r.manuallyEdited && ["estimated", "not_verified"].includes(r.status))))
      expected.retailReference = next.retailReference;
    assert.deepEqual(next, expected);
    assert.equal(liveNotesError(next.liveNotes), null);
    const view = getLiveNotesView(next);
    assert.ok(next.liveNotes && view?.keyNotes.length && view.vibe && view.bestFor);
    assert.ok(retailPriceView(next));
  });
}
