import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import seed from "../data/products.json";
async function main() {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    { url: "http://localhost/golive" },
  );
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
  const { createElement, act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { LiveSessionProvider } =
    await import("../src/context/LiveSessionContext");
  const { SearchPanel } = await import("../src/components/golive/SearchPanel");
  const { GoLiveEntryChoice } =
    await import("../src/components/golive/GoLiveEntryChoice");
  const product = {
    ...seed[0],
    id: "boss",
    brand: "Hugo Boss",
    name: "The Scent For Her Absolute Special Edition Long Identifying Name",
    concentration: "Eau de Parfum",
    size: "50 mL",
    condition: "Tester",
    sku: "unique-sku",
    barcode: "123456",
    inventory: 3,
    image: "",
    liveNotes: {
      keyNotes: ["Osmanthus", "Peach", "Coffee"],
      vibe: "warm",
      bestFor: "evening",
      source: "manual",
      updatedAt: "",
    },
  };
  const session = {
    id: "live_cleanup",
    name: "test december live",
    status: "ended",
    startedAt: "2026-12-01T12:00:00Z",
    endedAt: "2026-12-01T12:01:00Z",
    operator: "test",
  };
  const requests: { url: string; body: unknown }[] = [];
  let history = false,
    deleteResponse = 200;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/products") return Response.json([product]);
    if (url.endsWith("/session/active"))
      return Response.json(
        history
          ? { session: null, recentSessions: [session] }
          : { session: { id: "live_active" }, recent: [] },
      );
    if (url.endsWith("/select") || url.endsWith("/queue")) {
      requests.push({ url, body: JSON.parse(String(init?.body)) });
      return Response.json({ ok: true });
    }
    if (init?.method === "DELETE") {
      requests.push({ url, body: null });
      return Response.json(
        deleteResponse === 200
          ? { ok: true }
          : {
              error:
                "Cannot delete: SaleRecords. Business history is preserved.",
            },
        { status: deleteResponse },
      );
    }
    throw Error("Unexpected " + url);
  };
  const root = createRoot(document.getElementById("root")!);
  await act(async () =>
    root.render(
      createElement(LiveSessionProvider, {
        children: createElement(SearchPanel),
      }),
    ),
  );
  const input = document.querySelector("input")!;
  const change = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  for (const query of ["absolute", "HUGO BOSS", "unique-sku", "123456"]) {
    await change(query);
    assert.ok(
      document.body.textContent?.includes(product.name),
      "name/brand/SKU/barcode search still finds the same result",
    );
    const name = document.querySelector("p[title]")!;
    assert.equal(name.getAttribute("title"), product.name);
    assert.ok(
      document.body.textContent?.includes(
        "Hugo Boss · Eau de Parfum · 50 mL · Tester",
      ),
    );
  }
  assert.ok(document.body.textContent?.includes("Osmanthus"));
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === text,
    )!;
  await act(async () => button("Load Now").click());
  assert.deepEqual(requests.pop(), {
    url: "/api/live/select",
    body: { productId: "boss" },
  });
  assert.equal(input.value, "");
  await change("unique-sku");
  await act(async () => button("+ Queue").click());
  assert.deepEqual(requests.pop(), {
    url: "/api/live/queue",
    body: { productId: "boss", action: "add" },
  });
  assert.equal(input.value, "");
  history = true;
  await act(async () =>
    root.render(createElement(GoLiveEntryChoice, { onStarted: () => {} })),
  );
  let confirmation = "";
  dom.window.confirm = (message) => {
    confirmation = String(message);
    return false;
  };
  const del = () =>
    document.querySelector<HTMLButtonElement>(
      'button[aria-label="Delete empty session test december live"]',
    )!;
  await act(async () => del().click());
  assert.ok(confirmation.includes(session.name));
  assert.ok(/2026|Dec|12/.test(confirmation));
  assert.equal(requests.length, 0, "cancelled confirmation sends no request");
  dom.window.confirm = () => true;
  deleteResponse = 409;
  await act(async () => del().click());
  assert.ok(
    document
      .querySelector('[role="alert"]')
      ?.textContent?.includes("SaleRecords"),
  );
  assert.ok(del(), "blocked session remains visible");
  deleteResponse = 200;
  await act(async () => del().click());
  assert.equal(del(), null, "successful deletion immediately removes the row");
  assert.equal(document.body.textContent?.includes(session.name), false);
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "Go Live UI: full search identity/title, name/brand/SKU/barcode matches, Load Now/Queue requests, cleanup name/date confirmation, cancel/block/error preservation and immediate row removal passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
