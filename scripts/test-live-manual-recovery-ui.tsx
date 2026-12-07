import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
async function main() {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: "https://amoruh.test/internal/live-manual-recovery",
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
  const Page = (await import("../src/app/internal/live-manual-recovery/page"))
    .default;
  const name = "12/06(#129 SUN NIGHT)",
    writes: Record<string, unknown>[] = [];
  const session: {
    id: string;
    name: string;
    status: string;
    manualRecovery?: { id: string };
  } = { id: "live_dec6", name, status: "ended" };
  const sales = [
    {
      sale: {
        id: "sale_27",
        liveOrderNumber: 27,
        status: "completed",
        saleVersion: 1,
        price: 30,
        productId: "p1",
        quantity: 1,
        landedCostAtSale: 12,
        provisional: { committedQuantity: 1 },
      },
    },
  ];
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      if (body.action === "finalize") {
        session.manualRecovery = { id: "dec6-129-manual-v1" };
        return Response.json({ converted: true });
      }
      throw Error("Unexpected POST action");
    }
    return Response.json({
      session,
      previewHash: "reviewed-snapshot",
      issues: [],
      totals: {
        entries: 217,
        provisional: session.manualRecovery ? 0 : 217,
        confirmed: session.manualRecovery ? 217 : 0,
        canceled: 0,
        revenue: 6500,
        committedUnits: 217,
        missingCost: 0,
        costOfGoods: 2000,
        knownGrossProfit: 4500,
      },
      sales,
      products: [
        {
          id: "p1",
          brand: "Afnan",
          name: "9PM",
          sku: "old",
          barcode: "1",
          size: "100 mL",
          concentration: "EDP",
          inventory: 3,
        },
        {
          id: "p2",
          brand: "Mugler",
          name: "Alien",
          sku: "new",
          barcode: "2",
          size: "30 mL",
          concentration: "EDP",
          inventory: 5,
        },
      ],
    });
  };
  const root = createRoot(document.getElementById("root")!);
  await act(async () => root.render(createElement(Page)));
  assert.equal(
    writes.length,
    0,
    "opening or refreshing a preview must never apply recovery",
  );
  const field = (label: string) =>
    document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[aria-label="${label}"]`,
    )!;
  const change = async (label: string, value: string) =>
    act(async () => {
      const el = field(label),
        proto =
          el instanceof dom.window.HTMLTextAreaElement
            ? dom.window.HTMLTextAreaElement.prototype
            : dom.window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
      el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  const button = (label: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === label,
    )!;
  const finalize = () => button("Finalize session as manual confirmed");
  assert.equal(finalize().disabled, true);
  await change("Operator", "Admin");
  await change("Reason", "Auction sequence was incorrect; use manual recovery");
  await change("Confirm session name", "different LIVE");
  assert.equal(finalize().disabled, true);
  await change("Confirm session name", name);
  assert.equal(finalize().disabled, false);
  let confirmation = "";
  dom.window.confirm = (message) => {
    confirmation = String(message);
    return false;
  };
  await act(async () => finalize().click());
  assert.equal(writes.length, 0);
  assert.ok(confirmation.includes(name));
  assert.ok(confirmation.includes("217"));
  assert.ok(confirmation.includes("No second inventory deduction"));
  dom.window.confirm = () => true;
  await act(async () => finalize().click());
  assert.equal(writes.length, 1);
  assert.equal(writes[0].previewHash, "reviewed-snapshot");
  assert.equal(writes[0].confirmationName, name);
  assert.equal(finalize(), undefined);
  assert.ok(
    document.body.textContent?.includes(
      "TikTok reconciliation is disabled",
    ),
  );
  assert.ok(
    document.querySelector('a[href="/golive/sessions/live_dec6#orders"]'),
  );
  assert.equal(
    button("Correct / cancel"),
    undefined,
    "special page is conversion-only",
  );
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "Manual recovery UI: preview never applies; exact-name/operator/reason and confirmation gates; conversion-only page and link to normal LIVE History passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
