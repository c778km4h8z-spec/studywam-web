import nodeTest from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { encodeSseEvent } from "../shared/sse.ts";
import { readStudyApiStream } from "../src/ai/studyApi.ts";
import { createThinkingClock, thinkingSeconds } from "../src/solve/thinkingProgress.ts";
import { createServer } from "vite";

const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

nodeTest("思考计时：由 thinking 开始、回答字结束，续写再想的时长累加", () => {
  let now = 1_000;
  const clock = createThinkingClock(() => now);
  assert.equal(clock.end(), null, "没收到 thinking 就没有时长");
  assert.equal(clock.start(), 1_000);
  now = 3_000;
  assert.equal(clock.start(), null, "同一段思考不重复开始");
  now = 5_400;
  assert.equal(clock.end(), 4);
  assert.equal(clock.end(), null);
  clock.start();
  now = 7_400;
  assert.equal(clock.end(), 6, "第二段思考累加到同一条回答");
  assert.equal(thinkingSeconds(200), 1, "不足 1 秒也不写 0 秒");
});

function protocol(...events: string[]) {
  return new Response(events.join("")).body as ReadableStream<Uint8Array>;
}

nodeTest("流读取：thinking 事件触发 onThinking，只取回答文字", async () => {
  let thinking = 0;
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => new Response(protocol(
      encodeSseEvent("start", { requestId: "r" }),
      encodeSseEvent("thinking", {}),
      encodeSseEvent("delta", { text: "先看" }),
      encodeSseEvent("thinking", {}),
      encodeSseEvent("delta", { text: "这里" }),
      encodeSseEvent("done", { finishReason: "stop" }),
    ), { status: 200 }),
    onDelta: () => {},
    onThinking: () => { thinking += 1; },
  }, { method: "POST" });
  assert.equal(thinking, 2);
  assert.equal(result.text, "先看这里");
});

nodeTest("流读取：start 之前的 thinking 被忽略，不中断回答", async () => {
  let thinking = 0;
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => new Response(protocol(
      encodeSseEvent("thinking", {}),
      encodeSseEvent("start", { requestId: "r" }),
      encodeSseEvent("delta", { text: "好" }),
      encodeSseEvent("done", { finishReason: "stop" }),
    ), { status: 200 }),
    onDelta: () => {},
    onThinking: () => { thinking += 1; },
  }, { method: "POST" });
  assert.equal(thinking, 0);
  assert.equal(result.text, "好");
});

const pendingConversation = [{ id: "u1", role: "user", displayText: "求 x", apiContent: "求 x" }];

async function renderChecks(ChatMessages: any, cc: any) {
{
  const html = renderToStaticMarkup(React.createElement(ChatMessages, {
    conversation: pendingConversation,
    aiBusy: true,
    solveThinkingPhase: "reasoning",
    thinkingStartedAt: Date.now() - 12_000,
    MathText,
  }));
  assert.ok(html.includes(cc.thinkingElapsed(12)), "after 8s the short word is followed by the elapsed time");
  assert.ok(html.includes("msc-status-phrase"), "the short word stays");
  assert.match(html, /aria-hidden="true">[^<]*/);
  assert.ok(html.includes(cc.thinkingSr));
  assert.equal(html.includes("老师 正在想"), false, "the wait does not repeat the teacher's name");
}
{
  const html = renderToStaticMarkup(React.createElement(ChatMessages, {
    conversation: pendingConversation,
    aiBusy: true,
    solveThinkingPhase: "reasoning",
    thinkingStartedAt: Date.now() - 5_000,
    MathText,
  }));
  assert.equal(html.includes("msc-status-elapsed"), false, "no timer before 8 seconds");
  assert.ok(html.includes("msc-status-phrase"));
}
{
  const html = renderToStaticMarkup(React.createElement(ChatMessages, {
    conversation: pendingConversation,
    aiBusy: true,
    solveThinkingPhase: "reasoning",
    thinkingStartedAt: null,
    MathText,
  }));
  assert.equal(html.includes("msc-status-elapsed"), false);
  assert.ok(html.includes("msc-status-phrase"));
}
{
  const conversation = [
    { id: "u1", role: "user", displayText: "求 x", apiContent: "求 x" },
    { id: "a1", role: "assistant", displayText: "先看条件", apiContent: "先看条件" },
    { id: "u2", role: "user", displayText: "x=3?", apiContent: "x=3?" },
    { id: "a2", role: "assistant", displayText: "再验算一下", apiContent: "再验算一下" },
  ];
  const html = renderToStaticMarkup(React.createElement(ChatMessages, {
    conversation,
    thinkingSecondsById: { a2: 7 },
    MathText,
  }));
  assert.ok(html.includes(cc.thoughtFor(7)));
  assert.equal(html.split("msc-line-thought").length - 1, 1);
}
}

nodeTest("等待行在短词后超过 8 秒才加「 · N 秒」（秒数对读屏隐藏，不带老师名字），关闭思考时保留状态短句；回答上方只在有记录时写「思考了 N 秒」", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
    const { conversationCopy } = await vite.ssrLoadModule("/src/copy/conversation.ts");
    await renderChecks(ChatMessages, conversationCopy);
  } finally { await vite.close(); }
});
