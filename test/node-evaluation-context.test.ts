import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { buildFollowUpContextMessages } from "../src/explain/contextPlanner.ts";
import { restoreDiagramMarkers } from "../shared/diagramMessage.ts";
import { mount } from "./support-dom.ts";
import { persistFixtureHistory, wrapDurableStudyFetch } from "./support-durable-study.ts";

const internal = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
const spec = { schemaVersion: 1, type: "plot", title: "Line", alt: "A straight line", x: [0, 2], fns: [{ expr: "x+1", label: "Line", role: "student" }] } as const;
const polluted = `before${internal}after`;
const diagrams = [{ at: "before".length + internal.length, spec }];
const cleanWithDiagram = restoreDiagramMarkers("beforeafter", [{ at: "before".length, spec }]);

test("explain follow-up sanitizes assistant display and API fallback without changing student text or diagrams", () => {
  const student = `My quoted text: ${internal}; $x < 2$`;
  const priorMessages = [
    { role: "user", displayText: student },
    { role: "assistant", displayText: polluted, apiContent: "unused", diagrams },
    { role: "assistant", apiContent: polluted, diagrams },
    { role: "user", apiContent: student },
  ];
  const snapshot = JSON.stringify(priorMessages);
  const result = buildFollowUpContextMessages({ problem: "x+1", explanation: student, feedbackForHistory: "Check the sign.", priorMessages, imageCount: 0 });
  assert.equal(result.digestedTurnCount, 0);
  assert.deepEqual(result.apiMessages.slice(1).map(message => message.content), [student, cleanWithDiagram, cleanWithDiagram, student]);
  assert.ok(result.apiMessages[0].content.includes(student), "the original student explanation stays intact");
  assert.equal(JSON.stringify(priorMessages), snapshot, "request projection cannot rewrite canonical history");
});

test("explain older-turn digest removes assistant metadata before clipping the recap", () => {
  const result = buildFollowUpContextMessages({
    problem: "x+1", explanation: "My reasoning", feedbackForHistory: "Check the sign.", imageCount: 0,
    priorMessages: [
      { role: "assistant", displayText: `${internal}visible recap: $x < 2$` },
      { role: "user", displayText: "甲".repeat(1_100_000) },
      { role: "user", displayText: "Continue" },
    ],
  });
  assert.ok(result.digestedTurnCount > 0);
  assert.match(result.apiMessages[0].content, /visible recap: \$x < 2\$/);
  assert.doesNotMatch(result.apiMessages[0].content, /node-evaluation|schemaVersion|verdict/);
  assert.equal(result.apiMessages.at(-1)?.content, "Continue");
});

test("mounted chat follow-up cleans old assistant metadata and preserves student text and image payloads", async () => {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
  const originalFetch = globalThis.fetch;
  const posts: Array<{ messages: Array<{ role: string; content: unknown }>; jobId?: string }> = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url);
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body));
      posts.push(body);
      if (path.endsWith("study-reply-submit")) return Response.json({ jobId: body.jobId, status: "queued" });
      assert.match(path, /ask-claude$/);
      return Response.json({ content: [{ type: "text", text: "Next question" }] });
    }
    assert.match(path, /study-reply-status/);
    const jobId = new URL(path, "http://localhost").searchParams.get("jobId");
    return Response.json({ jobId, status: "succeeded", response: { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: "Next question" }] }) } });
  };
  globalThis.fetch = wrapDurableStudyFetch(globalThis.fetch, { stream: false });
  try {
    const { default: useChat } = await vite.ssrLoadModule("/src/chat/useChatThread.ts");
    for (const withImage of [false, true]) {
      const student = `Quoted user input ${internal}; $x < 2$`;
      const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } };
      const userContent = withImage ? [image, { type: "text", text: student }] : student;
      let api: any;
      function Probe() {
        api = useChat({ accessToken: "test-token", historyOwnerId: "node-context-owner", refreshSession: async () => ({ access_token: "test-token" }), clearSession: () => {}, authSessionMessage: "expired", applyUsageResult: () => {}, persistChatHistory: async (session: any, messages: any[]) => persistFixtureHistory("node-context-owner", session, messages), makeSessionId: () => "chat-new" });
        return null;
      }
      const view = await mount(() => React.createElement(Probe));
      try {
        await act(async () => { await api.resume({ id: `chat-metadata-${withImage}`, problem: "x+1" }, [
          { id: "msg-student", role: "user", apiContent: userContent, displayText: student },
          { id: "msg-teacher", role: "assistant", apiContent: polluted, displayText: polluted, diagrams },
        ]); });
        await act(async () => { await api.send("Continue"); });
        const sent = posts.at(-1)!.messages;
        assert.deepEqual(sent[0].content, userContent);
        assert.equal(sent[1].content, cleanWithDiagram);
        assert.equal(sent.at(-1)?.content, "Continue");
        assert.equal(api.conversation[1].apiContent, polluted, "projection leaves the canonical source untouched");
      } finally { view.unmount(); }
    }
    assert.equal(posts.length, 2, "each explicit follow-up sends one request");
  } finally {
    globalThis.fetch = originalFetch;
    await vite.close();
  }
});
