import assert from "node:assert/strict";
import { checkCorrection, type Snapshot } from "./check-receipt-correction";
import { retailIdentity } from "../src/lib/retail-reference";

const link = { poId: "order", poLineId: "line", productId: "item" };
const receipt = { ...link, id: "receipt", reason: "po_receiving", lotId: "lot",
  receivingEventId: "event", quantityDelta: 3, saleId: null };
const before = {
  orders: [{ id: "order", status: "received" }],
  lines: [{ ...link, id: "line", receivedQty: 3, upc: "test" }, { poId: "order", productId: "other" }],
  events: [{ ...link, id: "event", type: "received", actualQty: 3 }],
  lots: [{ ...link, id: "lot", receivedQuantity: 3 }],
  transactions: [receipt],
  products: [{ id: "item", barcode: "test", inventory: 3 }, { id: "other", inventory: 7 },
    { id: "outside", inventory: 1 }],
} as unknown as Snapshot;
const after = structuredClone(before);
after.products[0].inventory = 0;
after.transactions.push({ ...after.transactions[0], id: "fix", reason: "manual_adjustment", quantityDelta: -3 });
for (const p of after.products.slice(0, 2)) {
  p.concentration = "Test";
  before.products.find(b => b.id === p.id)!.concentration = p.concentration;
  p.liveNotes = { source: "researched", keyNotes: ["Mint"], vibe: "Cool", bestFor: "Day", updatedAt: new Date().toISOString() };
  p.retailReference = { status: "estimated", priceCents: 100, currency: "USD", referenceSize: "1 mL",
    concentration: p.concentration, retailer: null, sourceUrl: null, checkedAt: "2020-01-01",
    identityKey: retailIdentity(p), manuallyEdited: false, verificationNotes: "Synthetic" };
}
checkCorrection(before, after, "receipt");
const invalid: ((s: Snapshot) => void)[] = [
  s => s.transactions.push(s.transactions[1]),
  s => s.transactions[1].lotId = "wrong",
  s => s.transactions[1].quantityDelta = -1,
  s => s.events.pop(),
  s => s.lines[0].receivedQty = 0,
  s => s.products[0].inventory++,
  s => s.products[1].inventory--,
  s => s.products[2].liveNotes = s.products[0].liveNotes,
  s => s.products[1].retailReference!.identityKey = "wrong",
];
for (const mutate of invalid) {
  const bad = structuredClone(after);
  mutate(bad);
  assert.throws(() => checkCorrection(before, bad, "receipt"));
}
assert.throws(() => checkCorrection(after, after, "receipt"));
before.products[0].liveNotes = { ...after.products[0].liveNotes!, source: "manual" };
assert.throws(() => checkCorrection(before, after, "receipt"));
delete before.products[0].liveNotes;
before.products[0].retailReference = { ...after.products[0].retailReference!, manuallyEdited: true };
assert.throws(() => checkCorrection(before, after, "receipt"));
console.log("Receipt correction checks passed");
