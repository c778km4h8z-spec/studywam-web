import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { askClaude, readStudyApiStream } from "../src/ai/studyApi.ts";
import { encodeSseEvent } from "../shared/sse.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: MemoryNotice } = await vite.ssrLoadModule("/src/memory/MemoryNotice.tsx");
const notices = await vite.ssrLoadModule("/src/memory/memoryNotices.ts");
const { MemoryRouter } = await vite.ssrLoadModule("react-router-dom");
test.after(() => vite.close());

const add = { op: "add", memoryId: "m-1", content: "喜欢先看图再看公式" };
const render = (messageId: string) => mount(() => React.createElement(MemoryRouter, null, React.createElement(MemoryNotice, { messageId })));

test("记忆提示：只显示「记忆已更新 · 管理记忆」，不展开具体内容、不提供撤销", async () => {
  notices.resetMemoryNotices();
  const { recordAnswerMemory } = await vite.ssrLoadModule("/src/memory/recordAnswerMemory.ts");
  recordAnswerMemory("reply-1", [add, { op: "forget", memoryId: "m-2", content: "旧目标" }]);
  const view = await render("reply-1");
  try {
    const status = view.find("[role=status]");
    assert.equal(status.textContent, "记忆已更新·管理记忆");
    assert.doesNotMatch(view.container.textContent || "", /喜欢先看图|旧目标|撤销/);
    assert.equal(view.findAll("button").length, 0);
    assert.equal(view.find("a.msc-memory-notice-action").getAttribute("href"), "/memory");
  } finally { view.unmount(); }
});

test("记忆提示：这一轮没有改动记忆的回答不显示任何内容", async () => {
  notices.resetMemoryNotices();
  const { recordAnswerMemory } = await vite.ssrLoadModule("/src/memory/recordAnswerMemory.ts");
  recordAnswerMemory("reply-2", []);
  recordAnswerMemory("reply-3", undefined);
  for (const id of ["reply-2", "reply-3", "reply-none"]) {
    const view = await render(id);
    try { assert.equal(view.container.textContent, ""); } finally { view.unmount(); }
  }
});

test("请求层：流里的 memory 事件与 JSON 结果里的 memory 都交给调用方；memoryTools: false 随请求发送", async () => {
  const bodies: any[] = [];
  const operations = [add];
  const streamed = await askClaude([{ role: "user", content: "请记住：先看图" }], "general", "chat" as any, "token", "default", {
    onReply: () => {},
    fetchImpl: async (_path: any, init: any) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(encodeSseEvent("start", { requestId: "r" }) + encodeSseEvent("delta", { text: "好的，先看图。" })
        + encodeSseEvent("usage", { usage: { remaining: 3 } }) + encodeSseEvent("memory", { operations })
        + encodeSseEvent("done", { finishReason: "stop" }), { headers: { "Content-Type": "text/event-stream" } });
    },
  } as any);
  assert.deepEqual(streamed.memory, operations);
  assert.equal(bodies[0].memoryTools, undefined, "默认不发送，由服务端决定");

  const json = await askClaude([{ role: "user", content: "检查我的讲解" }], "math", "explain", "token", "default", {
    memoryTools: false,
    fetchImpl: async (_path: any, init: any) => {
      bodies.push(JSON.parse(String(init.body)));
      return Response.json({ content: [{ type: "text", text: "讲得不错" }], usage: null, memory: [add, { op: "bogus" }] });
    },
  } as any);
  assert.equal(bodies[1].memoryTools, false);
  assert.deepEqual(json.memory, [add], "只接受格式正确的操作");

  const early = new Response(encodeSseEvent("memory", { operations }) + encodeSseEvent("start", { requestId: "r" }),
    { headers: { "Content-Type": "text/event-stream" } });
  await assert.rejects(readStudyApiStream("/api/ask-claude", "token", { fetchImpl: async () => early } as any, { method: "POST", body: "{}" } as any));
});
