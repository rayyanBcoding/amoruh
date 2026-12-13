import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import seed from "../data/products.json";
import type { LiveSessionStats } from "../src/lib/live-types";
async function main() {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: "https://amoruh.test/golive",
  });
  class Events {
    addEventListener() {}
    close() {}
  }
  Object.assign(globalThis, {
    window: dom.window,
    self: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    EventSource: Events,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createElement, act } = await import("react"),
    { createRoot } = await import("react-dom/client");
  const { LiveSessionProvider, useLiveSession } =
    await import("../src/context/LiveSessionContext");
  const { OrderDetailModal } =
    await import("../src/components/golive/OrderDetailModal");
  const { SessionStatsBar } =
    await import("../src/components/golive/SessionStatsBar");
  let state = "provisional",
    sessionStatus = "active",
    version = 0,
    released = false,
    changed = 0,
    loseResponse = true;
  let requestKey = "";
  const writes: Record<string, unknown>[] = [];
  const stats = () =>
    ({
      sessionId: "live170",
      liveTimeMs: 1000,
      productsPresented: 170,
      unitsSold: 0,
      revenue: 0,
      costOfGoods: 0,
      estimatedGrossProfit: null,
      presentationSellThrough: null,
      noSaleCount: 0,
      averageAuction: null,
      averageSellingPricePerUnit: null,
      highestAuction: null,
      topProductId: null,
      provisionalRevenue: state === "provisional" ? 30 : 0,
      provisionalCostOfGoods: state === "provisional" ? 20 : 0,
      provisionalGrossProfit: state === "provisional" ? 10 : null,
      provisionalUnits: state === "provisional" ? 2 : 0,
      provisionalOrders: state === "provisional" ? 1 : 0,
      provisionalOrdersMissingCost: 0,
    }) as LiveSessionStats;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/live/session/active")
      return Response.json({
        session: { id: "live170" },
        currentAuctionNumber: 171,
        recent: [],
        stats: stats(),
      });
    if (url === "/api/live/orders/sale170")
      return Response.json({
        row: {
          sale: {
            id: "sale170",
            liveSessionId: "live170",
            productId: "p1",
            sku: "p1",
            price: 30,
            quantity: 2,
            liveOrderNumber: 170,
            saleVersion: version,
            status: state,
            soldAt: "2026-12-13T01:00:00Z",
            landedCostAtSale: 10,
            provisional: {
              engine: "v1",
              source: "tiktok",
              state: released
                ? "released"
                : state === "completed"
                  ? "finalized"
                  : "reserved",
              committedQuantity: 2,
              allocations: [],
            },
          },
          product: { ...seed[0], name: "Cancelled fragrance" },
          status: state,
          financials: {
            unitCost: 10,
            totalCost: 20,
            profit: 10,
            margin: 1 / 3,
          },
        },
        session: {
          id: "live170",
          name: "Fixture LIVE",
          operator: "Host",
          status: sessionStatus,
        },
        editable: false,
        provisionalPriceEditable: state === "provisional",
        provisionalCancelEditable: state === "provisional",
        audit: [],
      });
    if (url === "/api/live/provisional-cancel") {
      const body = JSON.parse(String(init?.body));
      writes.push(body);
      if (!requestKey) {
        requestKey = body.idempotencyKey;
        state = "canceled";
        version++;
        released = true;
      } else assert.equal(body.idempotencyKey, requestKey);
      if (loseResponse) {
        loseResponse = false;
        throw Error("Lost response after successful commit");
      }
      return Response.json({ sale: { status: state } });
    }
    throw Error("Unexpected " + url);
  };
  function Screen() {
    const { data, refresh } = useLiveSession();
    return createElement(
      "div",
      null,
      data?.stats && createElement(SessionStatsBar, { stats: data.stats }),
      createElement(OrderDetailModal, {
        saleId: "sale170",
        onClose: () => {},
        onChanged: () => {
          changed++;
          void refresh();
        },
      }),
    );
  }
  const root = createRoot(document.getElementById("root")!);
  await act(async () =>
    root.render(
      createElement(LiveSessionProvider, { children: createElement(Screen) }),
    ),
  );
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === name,
    );
  const field = (name: string) =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="' + name + '"]',
    )!;
  const change = async (name: string, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value",
      )!.set!.call(field(name), value);
      field(name).dispatchEvent(
        new dom.window.Event("input", { bubbles: true }),
      );
    });
  assert.ok(button("Cancel sale"));
  assert.equal(writes.length, 0);
  await act(async () => button("Cancel sale")!.click());
  assert.equal(writes.length, 0, "opening confirmation never cancels");
  assert.ok(document.body.textContent?.includes("Cancel auction #170"));
  assert.ok(document.body.textContent?.includes("2 committed unit(s) once"));
  assert.ok(
    !document.querySelector('form[aria-label="Correct provisional price"]'),
    "avoid overlapping edit/cancel forms",
  );
  assert.equal(field("Cancellation operator").value, "Host");
  assert.equal(field("Cancellation reason").value, "Failed payment");
  assert.ok(button("Confirm cancellation")!.disabled);
  await act(async () => field("Confirm reservation release").click());
  assert.equal(button("Confirm cancellation")!.disabled, false);
  await change("Cancellation reason", "");
  assert.ok(button("Confirm cancellation")!.disabled);
  await change("Cancellation reason", "Payment failed; not shipped");
  await change("Cancellation operator", "");
  assert.ok(button("Confirm cancellation")!.disabled);
  await change("Cancellation operator", "Host");
  await act(async () => button("Back")!.click());
  assert.equal(writes.length, 0);
  assert.ok(
    document.querySelector('form[aria-label="Correct provisional price"]'),
  );
  await act(async () => button("Cancel sale")!.click());
  assert.equal(
    field("Confirm reservation release").checked,
    false,
    "Back resets stock acknowledgement",
  );
  await act(async () => field("Confirm reservation release").click());
  await act(async () => button("Confirm cancellation")!.click());
  assert.equal(writes.length, 1);
  assert.ok(
    document.body.textContent?.includes("retry this same cancellation safely"),
  );
  assert.equal(changed, 0);
  await act(async () => button("Confirm cancellation")!.click());
  assert.equal(writes.length, 2);
  assert.equal(writes[0].idempotencyKey, writes[1].idempotencyKey);
  assert.equal(writes[0].expectedVersion, 0);
  assert.equal(writes[1].expectedVersion, 0);
  assert.equal(writes[0].stockRestorationConfirmed, true);
  assert.equal(writes[0].reason, "Payment failed; not shipped");
  assert.equal(writes[0].sessionId, "live170");
  assert.equal(writes[0].saleId, "sale170");
  assert.equal(version, 1);
  assert.equal(changed, 1);
  assert.ok(document.body.textContent?.includes("Provisional Revenue$0"));
  assert.ok(document.body.textContent?.includes("Provisional Gross Profit—"));
  assert.ok(
    document.body.textContent?.includes("Cancelled sale retained for audit"),
  );
  assert.ok(
    !button("Cancel sale") && !button("Restore order"),
    "no duplicate release/restore affordance",
  );
  // Ended normal History opts into cancellation without enabling generic edits.
  state = "provisional";
  released = false;
  sessionStatus = "ended";
  await act(async () =>
    root.render(
      createElement(OrderDetailModal, {
        key: "ended",
        saleId: "sale170",
        readOnly: true,
        allowProvisionalCancellation: true,
        onClose: () => {},
        onChanged: () => {},
      }),
    ),
  );
  assert.ok(button("Cancel sale"));
  assert.ok(!button("Cancel order") && !button("Save changes"));
  await act(async () =>
    root.render(
      createElement(OrderDetailModal, {
        key: "readonly",
        saleId: "sale170",
        readOnly: true,
        onClose: () => {},
        onChanged: () => {},
      }),
    ),
  );
  assert.ok(
    !button("Cancel sale"),
    "read-only views require explicit history opt-in",
  );
  state = "completed";
  await act(async () =>
    root.render(
      createElement(OrderDetailModal, {
        key: "paid",
        saleId: "sale170",
        readOnly: true,
        allowProvisionalCancellation: true,
        onClose: () => {},
        onChanged: () => {},
      }),
    ),
  );
  assert.ok(!button("Cancel sale"));
  assert.ok(
    document.body.textContent?.includes("Payment is already confirmed"),
  );
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "Provisional cancellation UI: active/ended order editor, explicit operator/reason/stock confirmation, Back without mutation, stable lost-response retry, totals refresh, retained cancelled record, no duplicate restore and confirmed-payment guard passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
