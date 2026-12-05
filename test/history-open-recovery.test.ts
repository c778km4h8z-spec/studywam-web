import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";

/*
 * S2 旧对话打不开（docs/TEACHER_CHAT_SPACE_PLAN.md §1.2）。
 * 根因：App.tsx 把 useHistoryActions 的 cloudRuntime 只传了 { schedule }，没有 restoreConversation，
 * 本机只有摘要的旧对话在 hydrate() 里直接走 cloudLoadFailed，从不向云端取正文。
 */
const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
const { default: RecentHistory } = await vite.ssrLoadModule("/src/app/RecentHistory.tsx");
const { canOpenHistorySession } = await vite.ssrLoadModule("/src/history.ts");
const { default: React } = await import("react");
test.after(async () => { await vite.close(); });

test("root cause: App wires restoreConversation into useHistoryActions", () => {
  const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  const call = source.slice(source.indexOf("= useHistoryActions({"));
  const block = call.slice(0, call.indexOf("\n  });"));
  assert.match(block, /cloudRuntime:\s*\{[^}]*restoreConversation:\s*cloudRuntime\.restoreConversation/);
});

test("canOpenHistorySession: cloud body or local messages open; bare summaries and empty records do not", () => {
  assert.equal(canOpenHistorySession({ summaryOnly: true, cloudBody: true, messages: [] }), true);
  assert.equal(canOpenHistorySession({ messages: [{ role: "user" }] }), true);
  assert.equal(canOpenHistorySession({ summaryOnly: true, messages: [{ role: "assistant" }] }), false);
  assert.equal(canOpenHistorySession({ messages: [] }), false);
  assert.equal(canOpenHistorySession(null), false);
});

test("Recent lists an unopenable summary as a disabled item with the reason, and does not open it", async () => {
  const opened: string[] = [];
  const sessions = [
    { id: "full", title: "完整的", updatedAt: "2026-10-02", messages: [{ role: "user" }] },
    { id: "bare", title: "只有摘要", updatedAt: "2026-10-01", summaryOnly: true, messages: [] },
  ];
  const view = await mount(() => React.createElement(RecentHistory, { sessions, onOpen: (s: { id: string }) => opened.push(s.id), onOpenAll: () => {} }));
  try {
    const buttons = view.findAll(".msc-recent-item") as HTMLButtonElement[];
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].disabled, false);
    assert.equal(buttons[1].disabled, true);
    assert.ok(buttons[1].title.length > 0);
    buttons[0].click();
    buttons[1].click();
    assert.deepEqual(opened, ["full"]);
  } finally { view.unmount(); }
});
