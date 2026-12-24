import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
async function main() {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: "https://amoruh.test/golive/sessions/dec22",
  });
  Object.assign(globalThis, {
    window: dom.window,
    self: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const { createElement, act } = await import("react"),
    { createRoot } = await import("react-dom/client");
  const { OrderDetailModal } =
    await import("../src/components/golive/OrderDetailModal");
  const writes: { url: string; body: Record<string, unknown> }[] = [];
  let changed = 0;
  let eligible = true;
  const sale = {
    id: "sale170",
    liveOrderNumber: 170,
    status: "provisional",
    saleVersion: 0,
    price: 308011003993802,
    productId: "p1",
    sku: "old",
    quantity: 1,
    landedCostAtSale: 10,
    soldAt: "2026-12-22T23:00:00Z",
    provisional: { committedQuantity: 1, state: "reserved" },
  };
  globalThis.fetch = async (url, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      writes.push({ url: String(url), body });
      if (body.newPrice !== undefined) sale.price = body.newPrice;
      if (body.newProductId) sale.productId = body.newProductId;
      sale.saleVersion++;
      return Response.json({ sale });
    }
    if (String(url) === "/api/products")
      return Response.json([
        {
          id: "p2",
          brand: "Mugler",
          name: "Alien",
          concentration: "Eau de Parfum",
          size: "30 mL",
          condition: "New",
          sku: "alien30",
          barcode: "123",
          inventory: 3,
          status: "draft",
        },
      ]);
    return Response.json({
      row: {
        sale,
        status: sale.status,
        product: { brand: "Givenchy", name: "Gentleman Intense" },
        financials: {
          unitCost: 10,
          totalCost: 10,
          profit: sale.price - 10,
          margin: 0.5,
        },
      },
      session: {
        id: "dec22",
        name: "12/22 LIVE",
        status: "ended",
        operator: "Operator",
      },
      historyEditEligible: eligible,
      editable: false,
      provisionalPriceEditable: true,
      provisionalCancelEditable: true,
      audit: [],
    });
  };
  const root = createRoot(document.getElementById("root")!);
  const render = async () =>
    act(async () =>
      root.render(
        createElement(OrderDetailModal, {
          saleId: sale.id,
          readOnly: true,
          allowHistoricalCorrections: true,
          allowProvisionalCancellation: true,
          onClose: () => {},
          onChanged: () => changed++,
        }),
      ),
    );
  await render();
  assert.equal(writes.length, 0);
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === text,
    )!;
  const input = (label: string) =>
    document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[aria-label="${label}"]`,
    )!;
  const change = async (
    el: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) =>
    act(async () => {
      const proto =
        el instanceof dom.window.HTMLTextAreaElement
          ? dom.window.HTMLTextAreaElement.prototype
          : dom.window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
      el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  const price = () =>
    document.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
  assert.ok(button("Save changes"));
  assert.equal(
    document.querySelector<HTMLInputElement>('input[inputmode="numeric"]')!
      .disabled,
    true,
  );
  assert.equal(
    button("Update price"),
    undefined,
    "unified editor replaces price-only form",
  );
  await change(price(), "30");
  await act(async () => button("Save changes").click());
  assert.equal(writes[0].url, "/api/live/history-edit");
  assert.equal(writes[0].body.newPrice, 30);
  assert.equal(writes[0].body.sessionId, "dec22");
  assert.equal(writes[0].body.expectedVersion, 0);
  assert.equal(writes[0].body.newQuantity, undefined);
  assert.equal(changed, 1);
  assert.ok(
    document.body.textContent?.includes("$20"),
    "refetched profit shown after price edit",
  );
  await change(
    document.querySelector<HTMLInputElement>(
      'input[placeholder^="Change product"]',
    )!,
    "alien",
  );
  assert.ok(
    document.body.textContent?.includes(
      "Eau de Parfum · 30 mL · New · alien30",
    ),
  );
  await act(async () =>
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent?.includes("Mugler Alien"))!
      .click(),
  );
  assert.equal(
    button("Save changes").disabled,
    true,
    "product swap requires stock confirmation",
  );
  await act(async () => input("Confirm committed stock restoration").click());
  assert.equal(button("Save changes").disabled, false);
  await act(async () => button("Save changes").click());
  assert.equal(writes[1].body.newProductId, "p2");
  assert.equal(writes[1].body.stockCorrectionConfirmed, true);
  assert.equal(writes[1].body.expectedVersion, 1);
  assert.equal(changed, 2);
  assert.notEqual(writes[0].body.idempotencyKey, writes[1].body.idempotencyKey);
  assert.equal(
    button("Restore order"),
    undefined,
    "history edit capability never unlocks generic restore",
  );
  assert.ok(
    button("Cancel sale"),
    "existing provisional cancellation remains available",
  );
  eligible = false;
  sale.id = "terminal";
  sale.status = "canceled";
  await render();
  assert.equal(button("Save changes"), undefined);
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "LIVE History UI: normal ended-session editor; price/profit refresh; product identity; stock confirmation; versioned scoped requests; quantity/restore guards and existing cancellation preserved.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
