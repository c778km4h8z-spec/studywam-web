import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mount } from "./support-dom.ts";
import type { TeammateMessage } from "../shared/teammates.ts";
import type { RoomMessage } from "../shared/multiplayerProtocol.ts";
import { RoomImageCache } from "../src/multiplayer/roomImages.ts";
import { messageRowPropsEqual } from "../src/ui/messageRowEquality.ts";

const renders = new Map<string, number>();
const renderText = (text: string) => {
  renders.set(text, (renders.get(text) || 0) + 1);
  return React.createElement("span", null, text);
};
const vite = await createServer({
  configFile: false, envFile: false,
  server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
  plugins: [react(), { name: "text-render-probe", enforce: "pre", transform(_source, id) {
    if (id.endsWith("/src/ui/MathText.tsx")) return "export default function MathText({text}) { return globalThis.__d2TextProbe(text); }";
  } }],
});
(globalThis as unknown as Record<string, unknown>).__d2TextProbe = renderText;
test.after(async () => { await vite.close(); delete (globalThis as unknown as Record<string, unknown>).__d2TextProbe; });
const { TeammateMessageRow } = await vite.ssrLoadModule("/src/teammates/TeammateChat.tsx");
const { Message } = await vite.ssrLoadModule("/src/multiplayer/RoomView.tsx");

for (const kind of ["TeammateChat", "RoomView"] as const) test(`${kind}: only the last changed message renders, five historical rows render zero times`, async () => {
  let messages = Array.from({ length: 6 }, (_, index) => ({ id: `row-${index}`, text: `Answer ${index}`, at: "2026-11-14T00:00:00Z" }));
  const cache = new RoomImageCache(async () => { throw new Error("No images in this test"); });
  const redraws: string[] = [];
  const onRedraw = (speaker: string) => { redraws.push(speaker); };
  const row = (message: typeof messages[number]) => kind === "TeammateChat"
    ? React.createElement(TeammateMessageRow, { key: message.id, message: { ...message, role: "assistant", speaker: "teacher" } satisfies TeammateMessage,
      ownerId: "owner", sessionId: "session", memberCount: 0, renderText, isNew: false, speakerName: "Teacher" })
    : React.createElement(Message, { key: message.id, message: { ...message, seq: Number(message.id.slice(4)), kind: "ai", speaker: "teacher", name: "Teacher", ownerId: "owner", ownerNickname: "Owner" } satisfies RoomMessage,
      roomId: "room", cache, mine: false, hidden: false, mentioned: false, onRedraw });
  const view = await mount(() => React.createElement(React.Fragment, null, messages.map(row)));
  try {
    for (let index = 0; index < 6; index++) assert.ok(renders.get(`Answer ${index}`), `row ${index} mounted`);
    renders.clear();
    for (const suffix of ["one", "two", "three"]) {
      messages = messages.map((message, index) => ({ ...message, text: index === 5 ? `Streaming ${suffix}` : message.text }));
      await view.rerender();
    }
    for (let index = 0; index < 5; index++) assert.equal(renders.get(`Answer ${index}`) || 0, 0);
    for (const suffix of ["one", "two", "three"]) assert.equal(renders.get(`Streaming ${suffix}`), 1);
    assert.equal(view.findAll("article.msc-teammates-message").length, 6);
    assert.match(view.html(), /Streaming three/);
  } finally { view.unmount(); renders.clear(); cache.release(); }
});

test("message row equality invalidates display metadata, nested content and callback changes", () => {
  const previous = { message: { text: "Answer", quote: { text: "Question" }, images: [{ id: "image" }] }, onRedraw() {}, hidden: false };
  assert.equal(messageRowPropsEqual(previous, { ...previous, message: structuredClone(previous.message) }), true);
  assert.equal(messageRowPropsEqual(previous, { ...previous, hidden: true }), false);
  assert.equal(messageRowPropsEqual(previous, { ...previous, onRedraw() {} }), false);
  assert.equal(messageRowPropsEqual(previous, { ...previous, message: { ...previous.message, quote: { text: "Changed" } } }), false);
  assert.equal(messageRowPropsEqual(previous, { ...previous, message: { ...previous.message, images: [{ id: "replacement" }] } }), false);
});

test("TeammateChat row updates speaker, quote, bubble layout and fold threshold", async () => {
  const props = { message: { id: "teacher-row", role: "assistant", speaker: "teacher", text: "Explanation. ".repeat(160), at: "2026-11-14T00:00:00Z", quote: { messageId: "question", text: "Original question" } } satisfies TeammateMessage,
    ownerId: "owner", sessionId: "session", memberCount: 0, renderText, isNew: false, speakerName: "Teacher", readOnly: false, groupId: undefined as string | undefined };
  const view = await mount(() => React.createElement(TeammateMessageRow, props));
  try {
    assert.equal(view.findAll(".msc-message-fold-toggle").length, 0);
    props.readOnly = true;
    props.speakerName = "New teacher name";
    props.groupId = "group";
    props.message = { ...props.message, quote: { messageId: "question", text: "Updated question" } };
    await view.rerender();
    assert.equal(view.find(".msc-teammates-bubble-col > small").textContent, "New teacher name");
    assert.equal(view.find("blockquote").textContent, "Updated question");
    assert.equal(view.findAll("article.is-bubble .msc-message-fold-toggle").length, 1);
  } finally { view.unmount(); }
});

test("RoomView memo row redraw uses the latest callback and speaker, and disables cleanly", async () => {
  const calls: string[] = [];
  const cache = new RoomImageCache(async () => { throw new Error("No images"); });
  const props = { roomId: "room", cache, message: { seq: 1, id: "diagram", at: "2026-11-14T00:00:00Z", kind: "ai", speaker: "teacher", name: "Teacher", ownerId: "owner", ownerNickname: "Owner", text: '<diagram>{"type":"unknown"}</diagram>' } satisfies RoomMessage,
    mine: false, hidden: false, mentioned: false, onRedraw: ((speaker: string) => { calls.push(`first:${speaker}`); }) as ((speaker: string) => void) | undefined };
  const view = await mount(() => React.createElement(Message, props));
  try {
    await view.click(".msc-diagram button");
    props.message = { ...props.message, speaker: "mate-new" };
    props.onRedraw = speaker => { calls.push(`latest:${speaker}`); };
    await view.rerender();
    await view.click(".msc-diagram button");
    assert.deepEqual(calls, ["first:teacher", "latest:mate-new"]);
    props.onRedraw = undefined;
    await view.rerender();
    assert.equal(view.findAll(".msc-diagram button").length, 0);
  } finally { view.unmount(); cache.release(); }
});
