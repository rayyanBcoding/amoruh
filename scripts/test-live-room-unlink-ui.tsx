import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
async function main() {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: "https://amoruh.test/internal/live-reconciliation",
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
  const { UnlinkRoomRecovery } =
    await import("../src/components/golive/UnlinkRoomRecovery");
  const writes: Record<string, unknown>[] = [];
  let changed = 0;
  let settled = false;
  let pending = false;
  globalThis.fetch = async (_url, init) => {
    if (init?.method === "POST") {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ unlinked: true });
    }
    return Response.json({
      session: {
        id: "live139",
        name: "12/26(#139 NIGHT)",
        startedAt: "2026-12-27T01:00:00Z",
        operator: "Admin",
      },
      roomIds: ["7716768263543311134"],
      entries: 185,
      provisional: settled ? 181 : 185,
      settled: settled ? 4 : 0,
      previewHash: "fresh-preview",
      issues: settled ? ["Some sales are settled; review required."] : [],
      recovery: pending
        ? {
            phase: "blocked",
            previewHash: "original-preview",
            operator: "Original operator",
            reason: "Original reason",
          }
        : null,
    });
  };
  const root = createRoot(document.getElementById("root")!);
  await act(async () =>
    root.render(
      createElement(UnlinkRoomRecovery, {
        sessionId: "live139",
        onChanged: () => changed++,
      }),
    ),
  );
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === text,
    )!;
  assert.equal(writes.length, 0);
  await act(async () => button("Preview unlink / resume").click());
  assert.equal(writes.length, 0);
  assert.ok(
    document.body.textContent?.includes(
      "185 entries · 185 provisional · 0 settled",
    ),
  );
  let confirmation = "";
  dom.window.confirm = (message) => {
    confirmation = String(message);
    return false;
  };
  await act(async () => button("Unlink this session’s TikTok room").click());
  assert.equal(writes.length, 0);
  assert.ok(confirmation.includes("12/26(#139 NIGHT)"));
  assert.ok(confirmation.includes("7716768263543311134"));
  assert.ok(confirmation.includes("185"));
  dom.window.confirm = () => true;
  await act(async () => button("Unlink this session’s TikTok room").click());
  assert.equal(writes.length, 1);
  assert.equal(writes[0].previewHash, "fresh-preview");
  assert.equal(writes[0].sessionId, "live139");
  assert.equal(changed, 1);
  settled = true;
  await act(async () => button("Preview unlink / resume").click());
  assert.equal(button("Unlink this session’s TikTok room").disabled, true);
  pending = true;
  await act(async () => button("Preview unlink / resume").click());
  assert.equal(
    document.querySelector<HTMLInputElement>('[aria-label="Unlink operator"]')!
      .readOnly,
    true,
  );
  await act(async () => button("Resume unlink cleanup").click());
  assert.equal(writes[1].previewHash, "original-preview");
  assert.equal(writes[1].operator, "Original operator");
  assert.equal(writes[1].reason, "Original reason");
  await act(async () => root.unmount());
  dom.window.close();
  console.log(
    "Unlink UI: explicit read-only preview; exact session/room/count confirmation; settled refusal; original-request resume; no initial mutation; refresh on success passed.",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
