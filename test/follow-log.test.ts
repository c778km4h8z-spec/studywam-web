import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React, { act, useRef } from "react";
import { mount, window, type Mounted } from "./support-dom.ts";

const { useFollowLog } = await import("../src/ui/useFollowLog.ts");

type Api = ReturnType<typeof useFollowLog>;

class TestResizeObserver implements ResizeObserver {
  static instances: TestResizeObserver[] = [];
  readonly targets = new Set<Element>();
  disconnected = false;
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) { this.callback = callback; TestResizeObserver.instances.push(this); }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { this.disconnected = true; this.targets.clear(); }
  fire() { if (!this.disconnected) this.callback([], this); }
}
const originalResizeObserver = globalThis.ResizeObserver;
const views: Mounted[] = [];
test.before(() => { globalThis.ResizeObserver = TestResizeObserver; });
test.afterEach(() => { for (const view of views.splice(0)) view.unmount(); });
test.after(() => { globalThis.ResizeObserver = originalResizeObserver; });

function Harness({ count, visible, onApi }: { count: number; visible: boolean; onApi: (api: Api) => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const api = useFollowLog(ref, [count, visible]);
  onApi(api);
  return visible ? React.createElement("div", { ref, id: "log", onScroll: api.onScroll }, React.createElement("article", { id: "message" })) : null;
}

/** jsdom has no layout: stub the three numbers the hook reads. */
function stubLayout(el: HTMLElement, state: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => state.scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => state.clientHeight });
  Object.defineProperty(el, "scrollTop", { configurable: true, get: () => state.scrollTop, set: (v: number) => { state.scrollTop = v; } });
}

async function scrollTo(el: HTMLElement, state: { scrollTop: number }, top: number) {
  el.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true }));
  state.scrollTop = top;
  await act(async () => { el.dispatchEvent(new window.Event("scroll", { bubbles: true })); });
}

async function setup() {
  let api!: Api;
  let count = 1;
  let visible = true;
  const view = await mount(() => React.createElement(Harness, { count, visible, onApi: next => { api = next; } }));
  views.push(view);
  const el = view.find("#log") as HTMLElement;
  const state = { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 };
  stubLayout(el, state);
  return { view, el, state, api: () => api, observer: () => TestResizeObserver.instances.at(-1)!,
    grow: async (by: number) => { state.scrollHeight += by; count += 1; await view.rerender(); },
    show: async (next: boolean) => { visible = next; await view.rerender(); } };
}

test("at the bottom, new content is followed", async () => {
  const { el, state, api, grow } = await setup();
  await scrollTo(el, state, 600);
  assert.equal(api().atBottom, true);
  await grow(200);
  assert.equal(state.scrollTop, state.scrollHeight);
  assert.equal(api().atBottom, true);
});

test("scrolling up past the threshold stops following and reports not at the bottom", async () => {
  const { el, state, api, grow } = await setup();
  await scrollTo(el, state, 300);
  assert.equal(api().atBottom, false);
  await grow(200);
  assert.equal(state.scrollTop, 300);
  assert.equal(api().atBottom, false);
  // Within 80px of the bottom still counts as the bottom.
  await scrollTo(el, state, state.scrollHeight - state.clientHeight - 79);
  assert.equal(api().atBottom, true);
});

test("first scroll after a zero-sized mount can be a real upward scroll", async () => {
  const { el, state, api, observer } = await setup();
  await scrollTo(el, state, 300);
  observer().fire();
  assert.equal(state.scrollTop, 300);
  assert.equal(api().atBottom, false);
});

test("jumpToLatest goes to the bottom and follows again", async () => {
  const { el, state, api, grow } = await setup();
  await scrollTo(el, state, 100);
  assert.equal(api().atBottom, false);
  await act(async () => { api().jumpToLatest(); });
  assert.equal(state.scrollTop, state.scrollHeight);
  assert.equal(api().atBottom, true);
  await grow(150);
  assert.equal(state.scrollTop, state.scrollHeight);
});

test("setFollowing(false) holds the position until the reader returns to the bottom", async () => {
  const { state, api, grow } = await setup();
  await act(async () => { api().setFollowing(false); });
  const before = state.scrollTop;
  await grow(100);
  assert.equal(state.scrollTop, before);
  assert.equal(api().atBottom, false);
});

test("footer shrink scrolls before ResizeObserver and keeps following", async () => {
  const { el, state, api, observer } = await setup();
  await scrollTo(el, state, 600); // Establish layout after jsdom's initial zero-sized mount.
  state.clientHeight = 300;
  await act(async () => { el.dispatchEvent(new window.Event("scroll")); });
  assert.equal(state.scrollTop, state.scrollHeight);
  observer().fire();
  assert.equal(api().atBottom, true);
});

test("ResizeObserver alone follows footer and late content growth", async () => {
  const { el, state, api, observer } = await setup();
  await scrollTo(el, state, 600);
  const resize = observer();
  assert.ok(resize.targets.has(el));
  assert.ok(resize.targets.has(el.firstElementChild!));
  state.clientHeight = 280; resize.fire();
  assert.equal(state.scrollTop, state.scrollHeight);
  state.scrollHeight += 220; resize.fire();
  assert.equal(state.scrollTop, state.scrollHeight);
  assert.equal(api().atBottom, true);
});

test("a real upward scroll during layout change stays put through ResizeObserver", async () => {
  const { el, state, api, observer } = await setup();
  await scrollTo(el, state, 600);
  state.clientHeight = 300;
  await scrollTo(el, state, 250);
  observer().fire();
  assert.equal(state.scrollTop, 250);
  assert.equal(api().atBottom, false);
  state.scrollHeight += 120; observer().fire();
  assert.equal(state.scrollTop, 250);
});

test("ResizeObserver sees an upward scroll before its scroll event and does not pull it down", async () => {
  const { el, state, api, observer } = await setup();
  await scrollTo(el, state, 600);
  el.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true }));
  state.scrollTop = 200;
  state.clientHeight = 300;
  await act(async () => observer().fire());
  assert.equal(state.scrollTop, 200);
  assert.equal(api().atBottom, false);
});

test("an explicit stop survives resize even if the new geometry is near bottom", async () => {
  const { el, state, api, observer } = await setup();
  await scrollTo(el, state, 600);
  await act(async () => api().setFollowing(false));
  state.clientHeight = 500;
  await act(async () => { el.dispatchEvent(new window.Event("scroll")); });
  observer().fire();
  assert.equal(api().atBottom, false);
  state.scrollHeight += 100; observer().fire();
  assert.equal(state.scrollTop, 600);
});

test("jump restores following after resize and content growth", async () => {
  const { el, state, api, observer } = await setup();
  await scrollTo(el, state, 200);
  state.clientHeight = 300; observer().fire();
  assert.equal(state.scrollTop, 200);
  await act(async () => api().jumpToLatest());
  state.scrollHeight += 150; await act(async () => observer().fire());
  assert.equal(state.scrollTop, state.scrollHeight);
  assert.equal(api().atBottom, true);
});

test("conditional log unmount disconnects and remount observes the new element", async () => {
  const { view, el, state, api, show, observer } = await setup();
  await scrollTo(el, state, 600);
  const old = observer();
  await act(async () => api().jumpToLatest());
  await show(false);
  assert.equal(old.disconnected, true);
  assert.equal(old.targets.size, 0);
  await show(true);
  const next = view.find("#log") as HTMLElement;
  assert.notEqual(next, el);
  const newState = { scrollHeight: 900, clientHeight: 300, scrollTop: 0 };
  stubLayout(next, newState);
  assert.notEqual(observer(), old);
  assert.ok(observer().targets.has(next));
  observer().fire();
  assert.equal(newState.scrollTop, newState.scrollHeight);
});

test("the teammate and room shortcut takes a row below its scroller", () => {
  const css = readFileSync(new URL("../src/teammates/teammates.css", import.meta.url), "utf8");
  const rule = css.match(/\.msc-teammates-log-wrap\s*>\s*\.msc-jump-to-latest\s*\{[^}]+\}/)?.[0];
  assert.ok(rule);
  const style = window.document.createElement("style");
  style.textContent = `.msc-jump-to-latest { position: absolute; } ${rule}`;
  window.document.head.appendChild(style);
  try {
    const wrap = window.document.createElement("div"), log = window.document.createElement("div"), button = window.document.createElement("button");
    wrap.className = "msc-teammates-log-wrap"; log.className = "msc-teammates-log"; button.className = "msc-jump-to-latest";
    wrap.append(log, button); window.document.body.appendChild(wrap);
    try {
      assert.equal(button.previousElementSibling, log);
      assert.equal(window.getComputedStyle(button).position, "static");
      assert.equal(window.getComputedStyle(button).flex, "0 0 auto");
    } finally { wrap.remove(); }
  } finally { style.remove(); }
});


test("programmatic positions and scroll events without reader intent keep following", async () => {
  const { el, state, api, grow } = await setup();
  await grow(200); // Remember the position set by the controller.
  el.dispatchEvent(new window.WheelEvent("wheel", { bubbles: true }));
  state.scrollHeight += 1000;
  await act(async () => el.dispatchEvent(new window.Event("scroll")));
  await grow(100);
  assert.equal(state.scrollTop, state.scrollHeight, "own asynchronous scroll did not disable follow");
  await act(async () => api().setFollowing(true)); // Clear the previous reader-intent window.
  state.scrollTop = 100;
  await act(async () => el.dispatchEvent(new window.Event("scroll")));
  await grow(100);
  assert.equal(state.scrollTop, state.scrollHeight, "anchoring without reader intent did not disable follow");
  await act(async () => api().setFollowing(false));
  state.scrollTop = state.scrollHeight - state.clientHeight;
  await act(async () => el.dispatchEvent(new window.Event("scroll")));
  assert.equal(api().atBottom, false, "a programmatic return cannot resume an explicit stop");
});

test("a long reply stays at its start, shows the shortcut, and a local send reveals the bottom", async () => {
  const { el, state, api, grow, observer } = await setup();
  const reply = el.firstElementChild as HTMLElement;
  reply.className = "msc-teammates-message is-assistant";
  el.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
  reply.getBoundingClientRect = () => ({ top: 400 - state.scrollTop } as DOMRect);
  await grow(500);
  assert.equal(state.scrollTop, 392);
  assert.equal(api().atBottom, false);
  await grow(200);
  assert.equal(state.scrollTop, 392);
  await act(async () => api().jumpToLatest());
  assert.equal(state.scrollTop, state.scrollHeight);
  assert.equal(api().atBottom, true);
  await scrollTo(el, state, 100);
  await grow(200);
  assert.equal(state.scrollTop, 100);
  state.clientHeight = 250;
  await act(async () => observer().fire());
  assert.equal(state.scrollTop, 100);
  reply.className = "msc-teammates-message is-user";
  await act(async () => api().setFollowing(true));
  await grow(100);
  assert.equal(state.scrollTop, state.scrollHeight);
  assert.equal(api().atBottom, true);
});

for (const intent of ["touchmove", "keydown", "pointerdown"] as const) {
  test(`${intent} reader intent stops follow, detached logs no longer listen`, async () => {
    const { el, state, api, grow, show } = await setup();
    let event: Event;
    if (intent === "keydown") event = new window.KeyboardEvent(intent, { key: "PageUp", bubbles: true });
    else {
      event = new window.Event(intent, { bubbles: true });
      if (intent === "pointerdown") Object.defineProperty(event, "pointerType", { value: "mouse" });
    }
    el.dispatchEvent(event);
    state.scrollTop = 100;
    await act(async () => el.dispatchEvent(new window.Event("scroll")));
    assert.equal(api().atBottom, false);
    await grow(200);
    assert.equal(state.scrollTop, 100);
    await show(false);
    await act(async () => api().setFollowing(true));
    el.dispatchEvent(event); // The detached element must not grant new reader intent.
    await show(true);
    const next = window.document.querySelector("#log") as HTMLElement;
    const metrics = { scrollHeight: 1000, clientHeight: 400, scrollTop: 100 };
    stubLayout(next, metrics);
    await act(async () => next.dispatchEvent(new window.Event("scroll")));
    await grow(100);
    assert.equal(metrics.scrollTop, metrics.scrollHeight);
  });
}
