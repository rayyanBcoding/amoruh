import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import seed from "../data/products.json";
import type { Product } from "../src/lib/types";
async function main() {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: "http://localhost/golive",
    pretendToBeVisual: true,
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
  const { LiveSessionProvider } =
    await import("../src/context/LiveSessionContext");
  const { AskAmoruhPanel } =
    await import("../src/components/golive/AskAmoruhPanel");
  const product = {
    ...seed[0],
    id: "finder",
    brand: "Hugo Boss",
    name: "The Scent For Her Absolute Long Identifying Fragrance Name",
    gender: "women",
    status: "active",
    inventory: 2,
    liveNotes: {
      keyNotes: ["Vanilla", "Coffee"],
      vibe: "Sweet, gourmand",
      bestFor: "Fall/winter · date night",
      source: "ai_draft",
      check: true,
      updatedAt: "2026-12-11",
    },
  };
  const sold = {
    ...product,
    id: "sold",
    name: "Sold-out vanilla",
    inventory: 0,
  };
  let displayedProduct = product;
  let current = "original",
    catalog = [product, sold],
    catalogFailure = false,
    actionFailure = false;
  const writes: { url: string; body: unknown }[] = [],
    catalogReads: RequestInit[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/products") {
      catalogReads.push(init ?? {});
      return catalogFailure
        ? Response.json({ error: "offline" }, { status: 503 })
        : Response.json(catalog);
    }
    if (
      url === "/api/live/session/active" ||
      url === "/api/live/test/session/active"
    )
      return Response.json({
        session: { id: "live_finder" },
        currentAuctionNumber: 27,
        currentProduct: { ...displayedProduct, id: current },
        recent: [],
      });
    if (url.endsWith("/select") || url.endsWith("/queue")) {
      const body = JSON.parse(String(init?.body));
      writes.push({ url, body });
      if (actionFailure)
        return Response.json({ error: "Session changed" }, { status: 409 });
      if (url.endsWith("/select")) current = body.productId;
      return Response.json({ ok: true });
    }
    throw Error("Unexpected request " + url);
  };
  const root = createRoot(document.getElementById("root")!);
  const render = async (
    mode: "real" | "test" = "real",
    shared?: typeof catalog,
  ) =>
    act(async () =>
      root.render(
        createElement(LiveSessionProvider, {
          key: mode,
          mode,
          children: createElement(AskAmoruhPanel, {
            catalog: shared as unknown as Product[] | undefined,
          }),
        }),
      ),
    );
  await render();
  const input = () =>
    document.querySelector<HTMLInputElement>(
      'input[aria-label="Ask AMORUH fragrance request"]',
    )!;
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === name,
    )!;
  const change = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value",
      )!.set!.call(input(), value);
      input().dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  const search = async (value: string) => {
    await change(value);
    await act(async () =>
      document
        .querySelector("form")!
        .dispatchEvent(
          new dom.window.Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
  };
  assert.equal(
    document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked,
    true,
  );
  await change("coffee vanilla women");
  assert.equal(
    document.querySelectorAll("article").length,
    0,
    "typing alone never stages or searches",
  );
  await act(async () =>
    document
      .querySelector("form")!
      .dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true }),
      ),
  );
  assert.equal(document.querySelectorAll("article").length, 1);
  assert.equal(writes.length, 0);
  assert.equal(current, "original");
  const title = document.querySelector("article p[title]")!;
  assert.equal(title.getAttribute("title"), product.brand + " " + product.name);
  assert.ok(title.className.includes("line-clamp-2"));
  assert.ok(
    document.body.textContent?.includes("Matches: vanilla · coffee · Women"),
  );
  assert.ok(document.body.textContent?.includes("Stock: 2 available"));
  assert.ok(document.body.textContent?.includes("Draft notes"));
  await act(async () => button("Load Now").click());
  assert.equal(current, product.id);
  assert.deepEqual(writes.pop(), {
    url: "/api/live/select",
    body: { productId: product.id },
  });
  await act(async () => button("+ Queue").click());
  assert.deepEqual(writes.pop(), {
    url: "/api/live/queue",
    body: { productId: product.id, action: "add" },
  });
  await search("vanilla under $40");
  assert.ok(
    document.body.textContent?.includes("No price ceiling was applied"),
  );
  assert.equal(writes.length, 0);
  await act(async () => button("Vanilla").click());
  assert.equal(input().value, "Vanilla");
  assert.equal(document.querySelectorAll("article").length, 1);
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  assert.equal(document.querySelectorAll("article").length, 2);
  const unavailable = [...document.querySelectorAll("article")].find((x) =>
    x.textContent?.includes("Sold-out vanilla"),
  )!;
  assert.ok(
    [...unavailable.querySelectorAll("button")].every((b) => b.disabled),
  );
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
  );
  // Stock changed after result was rendered: pre-action read must block staging.
  catalog = [{ ...product, inventory: 0 }, sold];
  await act(async () => button("Load Now").click());
  assert.equal(writes.length, 0);
  assert.ok(document.body.textContent?.includes("no longer available"));
  assert.equal(document.querySelectorAll("article").length, 0);
  catalog = [product, sold];
  await act(async () =>
    dom.window.dispatchEvent(new dom.window.Event("focus")),
  );
  assert.equal(document.querySelectorAll("article").length, 1);
  actionFailure = true;
  await act(async () => button("Load Now").click());
  assert.ok(document.body.textContent?.includes("Session changed"));
  assert.equal(button("Load Now").disabled, false);
  writes.length = 0;
  actionFailure = false;
  catalogFailure = true;
  await act(async () =>
    dom.window.dispatchEvent(new dom.window.Event("focus")),
  );
  assert.equal(
    document.querySelectorAll("article").length,
    0,
    "failed stock refresh hides stale recommendations",
  );
  assert.ok(document.body.textContent?.includes("Catalog unavailable"));
  catalogFailure = false;
  await act(async () => button("Refresh catalog").click());
  assert.equal(document.querySelectorAll("article").length, 1);
  assert.ok(catalogReads.every((r) => r.cache === "no-store"));
  await search("like BR540");
  assert.ok(
    document.body.textContent?.includes("Reference fragrance not found"),
  );
  assert.equal(document.querySelectorAll("article").length, 0);
  await render("test");
  await search("vanilla");
  await act(async () => button("+ Queue").click());
  assert.deepEqual(writes.pop(), {
    url: "/api/live/test/queue",
    body: { productId: product.id, action: "add" },
  });
  assert.equal(
    writes.length,
    0,
    "only explicit select/queue actions ever posted; no sale/no-sale/TikTok endpoint",
  );
  await render("real", catalog);
  await search("vanilla");
  const readsBeforeSharedUpdate = catalogReads.length;
  await render("real", [{ ...product, inventory: 0 }, sold]);
  assert.equal(
    document.querySelectorAll("article").length,
    0,
    "SSE catalog updates refresh available stock locally",
  );
  assert.equal(
    catalogReads.length,
    readsBeforeSharedUpdate,
    "shared catalog changes do not add network polling",
  );
  // Production regression: same visible Chrome Legend vibe, crowded catalog,
  // positive AVAILABLE on an intake-created draft, and no hidden result cutoff.
  const chrome = {
    ...product,
    id: "chrome",
    brand: "Azzaro",
    name: "Chrome Legend",
    inventory: 17,
    status: "draft",
    liveNotes: {
      ...product.liveNotes,
      keyNotes: ["Green Apple", "Tea"],
      vibe: "Fresh, clean, easy",
      bestFor: "Spring/summer · daytime, office",
    },
  };
  current = chrome.id;
  displayedProduct = chrome;
  const aliases = Array.from({ length: 15 }, (_, i) => ({
    ...product,
    id: "alias" + i,
    name: "Alias " + i,
    brand: "Aardvark",
    liveNotes: { ...product.liveNotes, vibe: "Aromatic", keyNotes: ["Tea"] },
  }));
  catalog = [...aliases, chrome];
  await render("test", catalog);
  await search("fresh");
  assert.equal(
    document.querySelector("article p[title]")!.textContent,
    "Chrome Legend",
    "literal Fresh outranks generic aliases",
  );
  assert.ok(
    document
      .querySelector("article")!
      .textContent?.includes("Fresh, clean, easy"),
  );
  assert.ok(
    document
      .querySelector("article")!
      .textContent?.includes("Stock: 17 available"),
  );
  assert.equal(
    button("Load Now").disabled,
    false,
    "draft is not a secondary stock veto",
  );
  const beforeChromeWrite = writes.length;
  await act(async () => button("Load Now").click());
  assert.equal(writes.length, beforeChromeWrite + 1);
  assert.deepEqual(writes.pop(), {
    url: "/api/live/test/select",
    body: { productId: "chrome" },
  });
  await act(async () => button("+ Queue").click());
  assert.deepEqual(
    writes.pop(),
    {
      url: "/api/live/test/queue",
      body: { productId: "chrome", action: "add" },
    },
    "stocked draft can use existing Queue behavior",
  );
  const exact = aliases.map((p) => ({
    ...p,
    liveNotes: { ...p.liveNotes, vibe: "Fresh" },
  }));
  catalog = [...exact, chrome];
  await render("test", catalog);
  await search("fresh");
  assert.ok(document.body.textContent?.includes("of 16 matches"));
  assert.equal(
    document.querySelector("article p[title]")!.textContent,
    "Chrome Legend",
    "currently displayed exact match wins ties without overriding relevance",
  );
  const firstPageNames = [...document.querySelectorAll("article p[title]")].map(
    (p) => p.textContent,
  );
  const beforePaging = writes.length;
  await act(async () => button("More matches").click());
  const secondPageNames = [
    ...document.querySelectorAll("article p[title]"),
  ].map((p) => p.textContent);
  assert.equal(
    new Set([...firstPageNames, ...secondPageNames]).size,
    16,
    "all 16 matches reachable without a silent cutoff",
  );
  assert.equal(
    writes.length,
    beforePaging,
    "paging cannot stage/sell/queue anything",
  );
  await act(async () => button("Previous matches").click());
  assert.equal(document.querySelectorAll("article").length, 10);
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "Ask AMORUH UI: submit/Enter form, chips, stock default/toggle, two-line identity, match reasons/draft caveat, no search writes, existing select/queue real/test routing, pre-action stock refresh, stale-stock/error handling and retry passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
