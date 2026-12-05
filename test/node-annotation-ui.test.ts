import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { withNodeAnnotation } from "../src/study/nodeAnnotation.ts";
import { turnsFromMessages } from "../src/ui/workingLineModel.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: Transcript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
test.after(() => vite.close());
const answer = { id: "msg-2-answer", role: "user", displayText: "Subtract two", revision: "r1" };
const base: Record<string, any>[] = [
  { id: "msg-0-problem", role: "user", displayText: "x + 2 = 5" },
  { id: "msg-1-prompt", role: "assistant", displayText: "How do you isolate x?" }, answer,
  { id: "msg-3-feedback", role: "assistant", displayText: "Check the sign", evaluation: { schemaVersion: 1, source: "ai", verdict: "stuck", targetMessageId: answer.id, targetRevision: "r1", stuckPoint: "Wrong sign" } },
];
const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

test("legacy corrections still remove, annotate and restore learning state without rendering an editor", async () => {
  let messages = base;
  let editable = true;
  const snapshot = JSON.stringify(base);
  const view = await mount(() => React.createElement(Transcript, { messages, mode: "solve", MathText,
    onEditNodeAnnotation: editable ? async () => assert.fail("removed editor must not save") : undefined,
  }));
  const assertFlat = () => {
    assert.equal(view.findAll(".msc-node-mark,.msc-node-annotation,.paper-slip-note,.msc-line-margin").length, 0);
    assert.match(view.html(), /Check the sign/);
  };
  try {
    assertFlat();
    assert.equal(turnsFromMessages(messages)[1].state, "stuck");
    messages = withNodeAnnotation(messages, answer.id, { state: "open", comment: "" });
    await view.rerender(); assertFlat();
    assert.equal(turnsFromMessages(messages)[1].state, "open");
    editable = false; await view.rerender(); assertFlat();
    messages = withNodeAnnotation(messages, answer.id, { state: "stuck", comment: "Check arithmetic instead" });
    await view.rerender(); assertFlat();
    assert.equal(turnsFromMessages(messages)[1].nodeAnnotation?.comment, "Check arithmetic instead");
    messages = withNodeAnnotation(messages, answer.id, null);
    await view.rerender(); assertFlat();
    assert.equal(turnsFromMessages(messages)[1].state, "stuck");
    assert.equal(messages[3], base[3]);
    assert.equal(JSON.stringify(base), snapshot);
  } finally { view.unmount(); }
});

test("busy and read-only transcripts cannot invoke the retired annotation save UI", async () => {
  let locked = false;
  let calls = 0;
  const view = await mount(() => React.createElement(Transcript, { messages: base, mode: "solve", MathText,
    aiBusy: locked, onEditNodeAnnotation: async () => { calls++; return false; },
  }));
  try {
    assert.equal(view.findAll(".msc-node-annotation,select,textarea").length, 0);
    locked = true; await view.rerender();
    assert.equal(view.findAll(".msc-node-annotation,select,textarea").length, 0);
    assert.equal(calls, 0);
    assert.equal(turnsFromMessages(base)[1].state, "stuck");
  } finally { view.unmount(); }
});
