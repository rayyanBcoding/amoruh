// The actual regular order editor, mocked HTTP only; no production writes.
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
async function main() {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: "https://amoruh.test/golive/sessions/live_dec6",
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
  const scope = await import("../src/lib/manual-recovery-scope");
  const session: import("../src/lib/live-types").LiveSession = {
    id: "live_dec6",
    name: scope.RECOVERY_NAME,
    status: "ended" as const,
    saleWorkflow: "manual" as const,
    startedAt: "2026-12-07T01:00:00Z",
    endedAt: "2026-12-07T04:00:00Z",
    operator: "Admin",
    manualRecovery: {
      id: scope.RECOVERY_ID,
      convertedAt: "2026-12-07T04:05:00Z",
      operator: "Admin",
      reason: "Manual conversion",
      saleIds: [
        "sale_ui",
        ...Array.from({ length: 216 }, (_, i) => "other_" + i),
      ],
    },
  };
  assert.equal(scope.isRecoveredManualSession(session), true);
  assert.equal(
    scope.isRecoveredManualSession({
      ...session,
      name: "12/06 (#129 SUN NIGHT)",
    }),
    false,
  );
  assert.equal(
    scope.isRecoveredManualSession({
      ...session,
      name: "Another historical LIVE",
    }),
    false,
  );
  assert.equal(
    scope.isRecoveredManualSession({ ...session, manualRecovery: undefined }),
    false,
  );
  const products = [
    {
      id: "p1",
      brand: "Afnan",
      name: "9PM",
      sku: "old",
      barcode: "1",
      size: "100 mL",
      inventory: 3,
    },
    {
      id: "p2",
      brand: "Mugler",
      name: "Alien",
      sku: "new",
      barcode: "2",
      size: "30 mL",
      inventory: 5,
    },
  ];
  let kind: "recovered" | "provisional" | "legacy" = "recovered",
    status = "completed",
    version = 1,
    price = 42,
    productId = "p1";
  let lost = false,
    changed = 0;
  const writes: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/products") return Response.json(products);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      writes.push({ url, body });
      if (!lost) {
        lost = true;
        throw Error("response lost");
      }
      if (url.endsWith("edit-sale")) {
        if (body.newPrice !== undefined) price = body.newPrice;
        if (body.newProductId) productId = body.newProductId;
      } else if (url.endsWith("cancel-sale")) status = "canceled";
      else throw Error("Unexpected correction endpoint");
      version++;
      return Response.json({ sale: { id: "sale_ui" } });
    }
    assert.equal(url, "/api/live/orders/sale_ui");
    const recovered = kind === "recovered";
    return Response.json({
      session: recovered
        ? session
        : {
            ...session,
            name: "Other LIVE",
            manualRecovery: undefined,
            status: kind === "legacy" ? "active" : "ended",
          },
      editable: recovered ? status === "completed" : kind === "legacy",
      ...(recovered ? { correctionMode: "manual_recovery" } : {}),
      audit: [],
      row: {
        status: status === "completed" ? "active" : "canceled",
        product: products.find((p) => p.id === productId),
        sale: {
          id: "sale_ui",
          productId,
          price,
          quantity: 1,
          status,
          saleVersion: version,
          sku: productId === "p1" ? "old" : "new",
          soldAt: "2026-12-07T02:00:00Z",
          liveOrderNumber: 27,
          ...(kind !== "legacy"
            ? { provisional: { committedQuantity: 1 } }
            : {}),
        },
        financials: {
          unitCost: 12,
          totalCost: 12,
          profit: price - 12,
          margin: (price - 12) / price,
        },
      },
    });
  };
  let root = createRoot(document.getElementById("root")!);
  const render = async (readOnly = false) =>
    act(async () =>
      root.render(
        createElement(OrderDetailModal, {
          saleId: "sale_ui",
          readOnly,
          onClose: () => {},
          onChanged: () => {
            changed++;
          },
        }),
      ),
    );
  await render();
  assert.equal(writes.length, 0);
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === text,
    )!;
  const set = async (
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
  const field = (label: string) =>
    document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[aria-label="${label}"]`,
    )!;
  const priceField = () =>
    document.querySelector<HTMLInputElement>("form input")!;
  assert.equal(
    document.querySelectorAll<HTMLInputElement>("form input")[1].disabled,
    true,
    "quantity stays immutable for this recovery",
  );
  await set(priceField(), "44.25");
  assert.equal(button("Save changes").disabled, true);
  await set(field("Correction operator"), "Admin");
  await set(field("Correction reason"), "Correct winning price");
  assert.equal(
    button("Save changes").disabled,
    false,
    "price-only change needs no stock acknowledgement",
  );
  await act(async () => button("Save changes").click());
  assert.ok(document.body.textContent?.includes("Network error"));
  await act(async () => button("Save changes").click());
  assert.equal(writes[0].url, "/api/live/edit-sale");
  assert.equal(writes[0].body.expectedVersion, 1);
  assert.equal(writes[0].body.newPrice, 44.25);
  assert.equal(writes[0].body.idempotencyKey, writes[1].body.idempotencyKey);
  assert.equal(changed, 1);
  const search = document.querySelector<HTMLInputElement>(
    'input[placeholder^="Change product"]',
  )!;
  await set(search, "Alien");
  const choice = [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Mugler Alien"),
  )!;
  assert.ok(choice);
  await act(async () => choice.click());
  await set(field("Correction reason"), "Wrong fragrance was recorded");
  assert.equal(button("Save changes").disabled, true);
  await act(async () => field("Confirm committed stock restoration").click());
  assert.equal(button("Save changes").disabled, false);
  await act(async () => button("Save changes").click());
  assert.equal(writes[2].url, "/api/live/edit-sale");
  assert.equal(writes[2].body.newProductId, "p2");
  assert.equal(writes[2].body.stockCorrectionConfirmed, true);
  assert.equal(writes[2].body.expectedVersion, 2);
  await set(
    field("Correction reason"),
    "Accidental extra sale; no goods shipped",
  );
  await act(async () => button("Cancel order").click());
  assert.equal(button("Yes, cancel order").disabled, true);
  assert.ok(
    document.body.textContent?.includes("actually committed unit(s) once"),
  );
  await act(async () => field("Confirm committed stock restoration").click());
  await act(async () => button("Yes, cancel order").click());
  assert.equal(writes[3].url, "/api/live/cancel-sale");
  assert.equal(writes[3].body.expectedVersion, 3);
  assert.equal(button("Restore order"), undefined);
  assert.ok(document.body.textContent?.includes("Cancelled order retained"));
  assert.equal(
    changed,
    3,
    "successful corrections notify History to refresh rows and totals",
  );
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("root")!);
  kind = "provisional";
  status = "completed";
  await render(true);
  assert.equal(document.querySelector("form"), null);
  assert.equal(
    button("Cancel order"),
    undefined,
    "other ended/provisional sessions stay locked",
  );
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("root")!);
  kind = "legacy";
  await render();
  assert.equal(
    document.querySelectorAll<HTMLInputElement>("form input")[1].disabled,
    false,
  );
  assert.equal(
    field("Correction reason"),
    null,
    "ordinary active legacy editor remains unchanged",
  );
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "Regular LIVE History UI: recovered price/product/cancel controls, reason/version/stock confirmation, normal endpoints, stable retry key, totals refresh callback, retained cancelled record and unrelated-session locks passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
