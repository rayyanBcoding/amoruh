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
  let amount = 170123456789,
    version = 0,
    sessionStatus = "active",
    priceEditable = true,
    missingCost = false,
    changed = 0,
    loseResponse = true,
    posted = 0;
  const writes: Record<string, unknown>[] = [];
  let idem = "";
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
      provisionalRevenue: amount,
      provisionalCostOfGoods: 10,
      provisionalGrossProfit: amount - 10,
      provisionalUnits: 1,
      provisionalOrders: 1,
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
            price: amount,
            quantity: 1,
            sku: "sku",
            productId: "p1",
            liveOrderNumber: 170,
            saleVersion: version,
            status: "provisional",
            landedCostAtSale: missingCost ? null : 10,
            soldAt: "2026-12-12T05:00:00Z",
            provisional: {
              engine: "v1",
              source: "tiktok",
              state: "reserved",
              committedQuantity: 1,
            },
          },
          product: { ...seed[0], id: "p1", name: "Auction 170 fragrance" },
          status: "provisional",
          financials: {
            unitCost: missingCost ? null : 10,
            totalCost: missingCost ? null : 10,
            profit: missingCost ? null : amount - 10,
            margin: missingCost ? null : (amount - 10) / amount,
          },
        },
        session: {
          id: "live170",
          name: "Current LIVE",
          status: sessionStatus,
          operator: "Host",
          saleWorkflow: "provisional",
        },
        editable: false,
        provisionalPriceEditable: priceEditable,
        audit: [],
      });
    if (url === "/api/live/provisional-price") {
      posted++;
      const body = JSON.parse(String(init?.body));
      writes.push(body);
      if (!idem) {
        idem = body.idempotencyKey;
        amount = body.newPrice;
        version++;
      } else assert.equal(body.idempotencyKey, idem);
      if (loseResponse) {
        loseResponse = false;
        throw Error("Lost response after commit");
      }
      return Response.json({ sale: { price: amount } });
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
        readOnly: sessionStatus === "ended",
        allowProvisionalPriceCorrection: sessionStatus === "ended",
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
  const field = (label: string) =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="' + label + '"]',
    )!;
  const change = async (label: string, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value",
      )!.set!.call(field(label), value);
      field(label).dispatchEvent(
        new dom.window.Event("input", { bubbles: true }),
      );
    });
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    );
  assert.ok(
    document.querySelector('form[aria-label="Correct provisional price"]'),
  );
  assert.ok(!button("Cancel order") && !button("Restore order"));
  assert.ok(!document.querySelector('input[placeholder^="Change product"]'));
  assert.equal(field("Price correction operator").value, "Host");
  assert.equal(
    field("Price correction reason").value,
    "Correct mistyped winning price",
  );
  assert.equal(posted, 0);
  for (const invalid of ["", "-1", "27.001", "10000000000000000000"]) {
    await change("Corrected provisional total price", invalid);
    assert.ok(button("Update price")!.disabled);
  }
  await change("Corrected provisional total price", "27");
  assert.ok(
    document.body.textContent?.includes("New provisional gross profit: $17"),
  );
  assert.equal(button("Update price")!.disabled, false);
  await change("Price correction reason", "");
  assert.ok(button("Update price")!.disabled);
  await change("Price correction reason", "Typo for #170");
  await act(async () => button("Update price")!.click());
  assert.equal(posted, 1);
  assert.ok(document.body.textContent?.includes("Network error"));
  assert.equal(changed, 0);
  await act(async () => button("Update price")!.click());
  assert.equal(posted, 2);
  assert.equal(changed, 1);
  assert.equal(version, 1, "lost-response retry did not apply twice");
  assert.equal(writes[0].idempotencyKey, writes[1].idempotencyKey);
  assert.equal(writes[0].expectedVersion, 0);
  assert.equal(writes[1].expectedVersion, 0);
  assert.deepEqual(
    Object.keys(writes[0]).sort(),
    [
      "saleId",
      "sessionId",
      "newPrice",
      "expectedVersion",
      "operator",
      "reason",
      "idempotencyKey",
    ].sort(),
  );
  assert.equal(writes[0].newPrice, 27);
  assert.equal(writes[0].sessionId, "live170");
  assert.ok(document.body.textContent?.includes("Provisional Revenue$27"));
  assert.ok(
    document.body.textContent?.includes("Provisional Gross Profit$17"),
    "existing context refresh updates running LIVE totals immediately",
  );
  assert.equal(field("Corrected provisional total price").value, "27");
  assert.ok(button("Update price")!.disabled);
  // Normal ended history may opt into this one capability; generic editing stays hidden.
  sessionStatus = "ended";
  await act(async () =>
    root.render(
      createElement(OrderDetailModal, {
        key: "ended",
        saleId: "sale170",
        readOnly: true,
        allowProvisionalPriceCorrection: true,
        onClose: () => {},
        onChanged: () => {},
      }),
    ),
  );
  assert.ok(
    document.querySelector('form[aria-label="Correct provisional price"]'),
  );
  assert.ok(!button("Cancel order") && !button("Save changes"));
  priceEditable = false;
  await act(async () =>
    root.render(
      createElement(OrderDetailModal, {
        key: "settled",
        saleId: "sale170",
        readOnly: true,
        allowProvisionalPriceCorrection: true,
        onClose: () => {},
        onChanged: () => {},
      }),
    ),
  );
  assert.ok(
    !document.querySelector("form"),
    "server settled/locked capability wins over page opt-in",
  );
  priceEditable = true;
  missingCost = true;
  await act(async () =>
    root.render(
      createElement(OrderDetailModal, {
        key: "unknown-cost",
        saleId: "sale170",
        onClose: () => {},
        onChanged: () => {},
      }),
    ),
  );
  await change("Corrected provisional total price", "28");
  assert.ok(
    document.body.textContent?.includes(
      "— (cost unavailable or price invalid)",
    ),
  );
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "Provisional price UI: #170→$27, live profit/revenue refresh, frozen-cost preview, price-only controls, no incidental post, invalid prices/reason gate, stable retry/version, ended-history opt-in, settled lock and unknown-cost handling passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
