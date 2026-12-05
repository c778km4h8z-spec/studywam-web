import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import React, { act } from "react";
import { mount, window } from "./support-dom.ts";
import { authDemoEnabled } from "../shared/runtimeFlags.ts";
import { DEMO_BEAT_MS, demoMessages, initialDemoReplay, reduceDemoReplay } from "../src/demo/replay.ts";
import { getDemoRecordings } from "../src/demo/recordings.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: DemoPage } = await vite.ssrLoadModule("/src/demo/DemoPage.tsx");
test.after(() => vite.close());
let reduced = false;
Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }) });

test("visitor demo gate accepts only the explicit build-time true flag", () => {
  for (const value of [undefined, false, true, "1", "TRUE", "false"]) assert.equal(authDemoEnabled({ VITE_AUTH_DEMO_ENABLED: value }), false);
  assert.equal(authDemoEnabled({}), false);
  assert.equal(authDemoEnabled({ VITE_AUTH_DEMO_ENABLED: "true" }), true);
});

test("replay advances atomically, pause ignores queued ticks, skip completes and restart removes old progress", () => {
  let state = initialDemoReplay();
  state = reduceDemoReplay(state, "advance", 15);
  assert.deepEqual(state, { visible: 2, playing: true });
  state = reduceDemoReplay(state, "toggle", 15);
  assert.equal(reduceDemoReplay(state, "advance", 15), state);
  assert.deepEqual(reduceDemoReplay(state, "next", 15), { visible: 3, playing: false });
  state = reduceDemoReplay(state, "skip", 15);
  assert.deepEqual(state, { visible: 15, playing: false });
  assert.equal(reduceDemoReplay(state, "toggle", 15), state);
  assert.deepEqual(reduceDemoReplay(state, "restart", 15), initialDemoReplay());
  assert.deepEqual(reduceDemoReplay({ visible: 14, playing: true }, "advance", 15), { visible: 15, playing: false });
  assert.ok((15 - 1) * DEMO_BEAT_MS < 30_000);
});

test("sentences retain message identity and diagrams use the appended position without mutating recordings", () => {
  const recording = getDemoRecordings("en")[1];
  const fixture = JSON.stringify(recording);
  const before = demoMessages(recording, 6), after = demoMessages(recording, 7), withDiagram = demoMessages(recording, 8);
  assert.equal(before.at(-1)?.id, after.at(-1)?.id);
  assert.equal(after.length, before.length);
  assert.ok(after.at(-1)!.displayText.includes("\n\n"));
  const diagram = withDiagram.at(-1)!.diagrams![0] as { at: number };
  assert.equal(diagram.at, after.at(-1)!.displayText.length);
  assert.equal(JSON.stringify(recording), fixture);
  assert.equal(demoMessages(recording, 1).length, 1);
});

test("component reveals a sentence after one timer, pause holds it, next/skip/end and subject resets remain usable", async () => {
  let returned = "";
  const storage = JSON.stringify({ local: { ...window.localStorage }, session: { ...window.sessionStorage } });
  const view = await mount(() => React.createElement(DemoPage, { theme: "day", onBack: () => { returned = "back"; }, onSignup: () => { returned = "signup"; } }));
  try {
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "1");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, DEMO_BEAT_MS + 40)); });
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "2");
    const answer = view.find("[data-study-message-id]");
    await view.click("[data-demo-play]");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, DEMO_BEAT_MS + 40)); });
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "2");
    await view.click("[data-demo-next]");
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "3");
    assert.equal(view.find("[data-study-message-id]"), answer);
    await view.click("[data-demo-skip]");
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-status"), "complete");
    assert.ok(view.find("[data-demo-complete]"));
    assert.equal(view.findAll(".msc-working-line [data-node-state]").length, 0);
    assert.equal(view.findAll('[data-demo-complete] [data-node-state="got_it"]').length, 1);
    await view.click("[data-demo-signup]");
    assert.equal(returned, "signup");
    await view.click('[data-demo-subject="chemistry"]');
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "1");
    assert.equal(view.findAll("[data-demo-complete]").length, 0);
    await view.click("[data-demo-back]");
    assert.equal(returned, "back");
    assert.equal(JSON.stringify({ local: { ...window.localStorage }, session: { ...window.sessionStorage } }), storage);
  } finally { view.unmount(); }
});

test("reduced motion starts paused, manual advance works and restart drops the completion without animations", async () => {
  reduced = true;
  const view = await mount(() => React.createElement(DemoPage, { theme: "night", onBack() {}, onSignup() {} }));
  try {
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-status"), "paused");
    await view.click("[data-demo-next]");
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "2");
    await view.click("[data-demo-skip]");
    assert.equal(view.findAll(".msc-answer-enter,.msc-student-enter,.msc-node-confirm").length, 0);
    await view.click("[data-demo-restart]");
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-status"), "paused");
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "1");
    assert.equal(view.findAll("[data-demo-complete]").length, 0);
  } finally { view.unmount(); reduced = false; }
});

test("leaving replay clears its sentence timer; remount begins without previous progress", async () => {
  const nativeSet = window.setTimeout.bind(window), nativeClear = window.clearTimeout.bind(window);
  const timers = new Set<number>();
  window.setTimeout = ((handler: TimerHandler, delay?: number) => {
    const id = nativeSet(handler, delay);
    if (delay === DEMO_BEAT_MS) timers.add(id);
    return id;
  }) as typeof window.setTimeout;
  window.clearTimeout = (id?: number) => { if (id !== undefined) timers.delete(id); nativeClear(id); };
  const view = await mount(() => React.createElement(DemoPage, { theme: "day", onBack() {}, onSignup() {} }));
  try { assert.equal(timers.size, 1); view.unmount(); assert.equal(timers.size, 0); }
  finally { window.setTimeout = nativeSet; window.clearTimeout = nativeClear; }
  const next = await mount(() => React.createElement(DemoPage, { theme: "day", onBack() {}, onSignup() {} }));
  try { assert.equal(next.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "1"); }
  finally { next.unmount(); }
});

test("background visibility suspends progression and returning waits a fresh sentence interval", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
  let visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  const view = await mount(() => React.createElement(DemoPage, { theme: "day", onBack() {}, onSignup() {} }));
  try {
    await act(async () => { visibility = "hidden"; document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, DEMO_BEAT_MS + 40)); });
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "1");
    await act(async () => { visibility = "visible"; document.dispatchEvent(new Event("visibilitychange")); });
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "1");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, DEMO_BEAT_MS + 40)); });
    assert.equal(view.find("[data-demo-page]").getAttribute("data-demo-visible-steps"), "2");
  } finally {
    view.unmount();
    if (descriptor) Object.defineProperty(document, "visibilityState", descriptor);
    else Reflect.deleteProperty(document, "visibilityState");
  }
});

test("demo modules cannot import learning runtime, request or persistence boundaries", () => {
  for (const path of ["DemoPage.tsx", "replay.ts", "recordings.ts", "useDemoReplay.ts"]) {
    const source = readFileSync(new URL(`../src/demo/${path}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\b(?:fetch|localStorage|sessionStorage|indexedDB|supabase|askClaude|useSolveSession|AccountRuntimeProviders)\b/);
  }
});
