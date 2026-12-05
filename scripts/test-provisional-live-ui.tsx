// npx tsx scripts/test-provisional-live-ui.tsx — mocked HTTP, no TikTok/Redis access.
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
async function main() {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    { url: "http://localhost/golive" },
  );
  class Events {
    addEventListener() {}
    close() {}
    onerror = null;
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
  const { createElement, act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { LiveSessionProvider, useLiveSession } =
    await import("../src/context/LiveSessionContext");
  let auction = 27;
  const requests: { key: string; auction: number }[] = [];
  let attempts = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/session/active"))
      return Response.json({
        session: { id: "session", saleWorkflow: "provisional" },
        currentAuctionNumber: auction,
      });
    if (url.endsWith("/record-sale")) {
      const body = JSON.parse(String(init?.body));
      requests.push({
        key: body.idempotencyKey,
        auction: body.expectedAuctionNumber,
      });
      attempts++;
      if (attempts === 1) {
        auction = 28;
        throw Error("Response lost AFTER the server committed");
      }
      return Response.json({
        saleId: "original-sale",
        presentationId: "original-presentation",
        liveOrderNumber: 27,
      });
    }
    throw Error("Unexpected request " + url);
  };
  function Harness() {
    const { data, recordSale } = useLiveSession();
    return createElement(
      "div",
      {},
      createElement("span", {}, String(data?.currentAuctionNumber)),
      createElement(
        "button",
        {
          onClick: () =>
            void recordSale({ productId: "p", quantity: 1, winningBid: 42 }),
        },
        "Record",
      ),
    );
  }
  let root = createRoot(document.getElementById("root")!);
  const render = async () =>
    act(async () =>
      root.render(
        createElement(LiveSessionProvider, {
          children: createElement(Harness),
        }),
      ),
    );
  await render();
  assert.match(document.body.textContent!, /27/);
  await act(async () =>
    document
      .querySelector("button")!
      .dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })),
  );
  assert.match(
    document.body.textContent!,
    /28/,
    "poll can see next auction after lost response",
  );
  await act(async () => root.unmount());
  root = createRoot(document.getElementById("root")!);
  await render();
  await act(async () =>
    document
      .querySelector("button")!
      .dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })),
  );
  assert.equal(requests.length, 2);
  assert.equal(
    requests[0].key,
    requests[1].key,
    "retry after reload retains idempotency key",
  );
  assert.deepEqual(
    requests.map((r) => r.auction),
    [27, 27],
    "retry retains original auction despite refreshed sequence",
  );
  assert.equal(auction, 28);
  assert.equal(
    dom.window.sessionStorage.getItem("amoruh:live:pending:real"),
    null,
    "known success clears retry state",
  );
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "LIVE UI:lost response after commit + page reload reuses original key and auction; no double sale/advance.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
