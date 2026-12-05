import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import React, { act, useState } from "react";

const vite = await createServer({ cacheDir: "node_modules/.vite-paper-navigation", server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: Transcript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { default: Sidebar } = await vite.ssrLoadModule("/src/solve/PaperSolveSidebar.tsx");
test.after(() => vite.close());
const messages: Record<string, unknown>[] = [{ id: "msg-1-question", role: "user", displayText: "原题" }];
for (let i = 1; i <= 30; i++) {
  messages.push({ id: `msg-1-prompt-${i}`, role: "assistant", displayText: `完整的第 ${i} 轮提问，不能只看折叠预览` });
  messages.push({ id: `msg-1-answer-${i}`, role: "user", displayText: `这是第 ${i} 轮我的完整回答` });
}
messages.push({ id: "msg-1-current", role: "assistant", displayText: "现在轮到你" });

test("焦点定位（复习卡来源）展开超过首批二十轮的折叠历史，并允许重复定位同一轮；右栏不再有步骤列表", async () => {
  const scrolls: unknown[] = [];
  Object.defineProperty(window.HTMLElement.prototype, "scrollTo", { configurable: true, value: (value: unknown) => scrolls.push(value) });
  function Harness() {
    const [focusTurn, setFocus] = useState<{ id: string; request: number }>();
    return React.createElement("div", null,
      React.createElement("div", { className: "msc-conversation-scroll" }, React.createElement(Transcript, { messages, sessionId: "navigation", focusTurn, MathText: ({ text }: { text: string }) => React.createElement("span", null, text) })),
      React.createElement(Sidebar, { problem: "原题" }),
      React.createElement("button", { type: "button", "data-test-focus": "25", onClick: () => setFocus((previous) => ({ id: "turn:msg-1-prompt-25", request: (previous?.request ?? 0) + 1 })) }, "定位"),
    );
  }
  const h = await mount(() => React.createElement(Harness));
  const target = () => h.container.querySelector('[data-anchor-id="turn:msg-1-prompt-25"]')!;
  assert.doesNotMatch(target().textContent || "", /完整的第 25 轮提问/);
  assert.equal(h.container.querySelectorAll(".paper-step-list").length, 0);
  assert.match(h.container.querySelector(".paper-solve-sidebar")?.textContent || "", /原题/);
  const button = h.container.querySelector<HTMLButtonElement>("[data-test-focus]")!;
  await act(async () => button.click());
  assert.match(target().textContent || "", /完整的第 25 轮提问/);
  assert.match(target().textContent || "", /这是第 25 轮我的完整回答/);
  const before = scrolls.length;
  await act(async () => button.click());
  assert.ok(scrolls.length > before);
  h.unmount();
});
