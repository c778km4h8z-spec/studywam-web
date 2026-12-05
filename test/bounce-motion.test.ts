import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { window } from "./support-dom.ts";
import { motionForPhase, type BounceMotion, type BounceMotionContext } from "../src/ui/bounceMotion.ts";
import useBounceMotion, { type UseBounceMotionContext } from "../src/ui/useBounceMotion.ts";
import type { StatusPool } from "../src/ui/statusPhrases.ts";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  plugins: [react()],
  server: { middlewareMode: true, hmr: false },
  appType: "custom",
  logLevel: "silent",
});
const { default: BounceDots } = await vite.ssrLoadModule("/src/ui/BounceDots.tsx") as {
  default: React.ComponentType<{ size?: "sm" | "md"; motion?: BounceMotion }>;
};
test.after(() => vite.close());

let reducedMotion = false;
const mediaListeners = new Set<() => void>();
const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: () => ({
    matches: reducedMotion,
    addEventListener: (_type: string, fn: () => void) => mediaListeners.add(fn),
    removeEventListener: (_type: string, fn: () => void) => mediaListeners.delete(fn),
  }),
});
test.beforeEach(() => { reducedMotion = false; });
test.after(() => {
  if (originalMatchMedia) Object.defineProperty(window, "matchMedia", originalMatchMedia);
  else Reflect.deleteProperty(window, "matchMedia");
});

type Input = { pool: StatusPool; phase: string; ctx: UseBounceMotionContext };

function probe(t: TestContext, initial: Partial<Input> = {}, strict = false) {
  let input: Input = { pool: "solve", phase: "reading", ctx: { active: true }, ...initial };
  let result: ReturnType<typeof useBounceMotion> | undefined;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let mounted = true;
  function Probe() {
    result = useBounceMotion(input.pool, input.phase, input.ctx);
    return result.present ? React.createElement("span", { "data-motion": result.motion }) : null;
  }
  const render = () => act(() => root.render(strict
    ? React.createElement(React.StrictMode, null, React.createElement(Probe))
    : React.createElement(Probe)));
  const unmount = () => {
    if (!mounted) return;
    act(() => root.unmount());
    container.remove();
    mounted = false;
  };
  t.after(unmount);
  render();
  return {
    container,
    get state() { return result!; },
    set(next: Partial<Input>) {
      input = { ...input, ...next, ctx: next.ctx ? { ...input.ctx, ...next.ctx } : input.ctx };
      render();
    },
    tick(ms: number) { act(() => t.mock.timers.tick(ms)); },
    unmount,
  };
}

function fakeTime(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
}

test("motion mapping and the hook agree on real phases and context signals", t => {
  reducedMotion = true;
  const cases: Array<[StatusPool, string, BounceMotionContext, BounceMotion]> = [
    ["solve", "preparing", {}, "open"],
    ["solve", "reading", {}, "read"],
    ["solve", "liveStatus", {}, "swap"],
    ["solve", "drawing", {}, "draw"],
    ["solve", "waiting_for_previous", {}, "orbit"],
    ["solve", "discovering", {}, "read"],
    ["solve", "reasoning", {}, "think"],
    ["solve", "composing", {}, "chat"],
    ["solve", "finalizing", {}, "orbit"],
    // No guessing from the conversation: only a live status line from the server turns the wait into "swap".
    ["solve", "reasoning", { liveStatus: true }, "swap"],
    ["solve", "composing", { liveStatus: true }, "chat"],
    ["explain", "reasoning", {}, "think"],
    ["explain", "reasoning", { liveStatus: true }, "swap"],
    ["explain", "reading", {}, "read"],
    ["chat", "reasoning", {}, "think"],
    ["chat", "reasoning", { liveStatus: true }, "swap"],
    ["boot", "loading", {}, "orbit"],
    ["boot", "preparing", {}, "open"],
    ["batchCheck", "queued", {}, "orbit"],
    ["batchCheck", "checking", {}, "swap"],
    ["batchCheck", "reading", {}, "read"],
    ["batchCheck", "preparing", {}, "read"],
    ["batchCheck", "finalizing", {}, "think"],
    ["solve", "reasoning", { drawing: true, liveStatus: true }, "draw"],
    ["boot", "loading", { drawing: true }, "draw"],
    ["solve", "reading", { answerStarted: true, drawing: true }, "gather"],
    ["chat", "unknown", {}, "think"],
  ];
  for (const [pool, phase, ctx, expected] of cases) {
    assert.equal(motionForPhase(pool, phase, ctx), expected, `${pool}.${phase} ${JSON.stringify(ctx)}`);
    const view = probe(t, { pool, phase, ctx });
    assert.equal(view.state.motion, expected, `hook: ${pool}.${phase}`);
    view.unmount();
  }
});

test("dots default to the existing think motion and keep the trace after all three balls", () => {
  const defaults = renderToStaticMarkup(React.createElement(BounceDots));
  assert.match(defaults, /class="msc-bounce msc-bounce-sm" data-motion="think" aria-hidden="true"/);
  for (const motion of ["read", "orbit", "open", "think", "draw", "swap", "gather", "chat"] as const) {
    const html = renderToStaticMarkup(React.createElement(BounceDots, { motion, size: "md" }));
    const host = document.createElement("div");
    host.innerHTML = html;
    const dots = host.firstElementChild!;
    assert.equal(dots.className, "msc-bounce msc-bounce-md");
    assert.equal(dots.getAttribute("data-motion"), motion);
    assert.equal(dots.querySelectorAll(":scope > .msc-bounce-ball > i").length, 3);
    assert.deepEqual([...dots.children].slice(0, 3).map(el => el.className),
      ["msc-bounce-ball", "msc-bounce-ball", "msc-bounce-ball"]);
    assert.equal(dots.querySelectorAll("svg").length, motion === "draw" ? 1 : 0);
    if (motion === "draw") {
      assert.equal(dots.children[3].tagName.toLowerCase(), "svg");
      assert.equal(dots.querySelector("path")?.getAttribute("d"), "M3.5 16.5 Q13.5 -7.5 23.5 16.5");
    }
  }
});

test("motions hold for 1600ms and only the latest pending phase survives", t => {
  fakeTime(t);
  const view = probe(t, { phase: "preparing" });
  for (const phase of ["reading", "reasoning", "composing", "finalizing"]) {
    view.tick(100);
    view.set({ phase });
  }
  view.tick(1199);
  assert.equal(view.state.motion, "open");
  view.tick(1);
  assert.equal(view.state.motion, "orbit");
  view.tick(20_000);
  assert.equal(view.state.motion, "orbit", "obsolete phases never replay");
});

test("returning to the displayed motion drops a transient drawing phase", t => {
  fakeTime(t);
  const view = probe(t);
  view.tick(100);
  view.set({ ctx: { drawing: true } });
  view.tick(100);
  view.set({ ctx: { drawing: false } });
  view.tick(1400);
  assert.equal(view.state.motion, "read");
  view.tick(1600);
  assert.equal(view.state.motion, "read");
});

test("each displayed motion gets its own hold and identical inputs do not restart it", t => {
  fakeTime(t);
  const view = probe(t);
  view.tick(1500);
  view.set({ phase: "discovering" });
  view.tick(100);
  view.set({ phase: "reasoning" });
  assert.equal(view.state.motion, "think");
  view.tick(100);
  view.set({ ctx: { drawing: true } });
  view.tick(1499);
  assert.equal(view.state.motion, "think");
  view.tick(1);
  assert.equal(view.state.motion, "draw");
});

test("first answer bypasses the hold, gathers once for 600ms, and does not restart on updates", t => {
  fakeTime(t);
  const view = probe(t);
  view.tick(100);
  view.set({ ctx: { active: false, answerStarted: true } });
  assert.deepEqual(view.state, { motion: "gather", present: true, reducedMotion: false });
  view.tick(100);
  view.set({ phase: "composing", ctx: { drawing: true } });
  view.tick(499);
  assert.equal(view.state.present, true);
  view.tick(1);
  assert.equal(view.state.present, false);
  view.set({ phase: "finalizing", ctx: { answerStarted: true } });
  view.tick(10_000);
  assert.equal(view.state.present, false);
});

test("a latched gather survives normal request completion until its original deadline", t => {
  fakeTime(t);
  const view = probe(t);
  view.tick(100);
  view.set({ ctx: { active: false, answerStarted: true } });
  view.tick(100);
  view.set({ ctx: { active: false, answerStarted: false } });
  view.tick(499);
  assert.equal(view.state.motion, "gather");
  assert.equal(view.state.present, true);
  view.tick(1);
  assert.equal(view.state.present, false);
});

test("a stable request key keeps gather terminal through later thinking events", t => {
  fakeTime(t);
  const view = probe(t, { ctx: { active: true, requestKey: "same-request" } });
  view.tick(100);
  view.set({ ctx: { active: false, answerStarted: true } });
  view.tick(100);
  view.set({ ctx: { active: false, answerStarted: false } });
  view.tick(100);
  view.set({ phase: "reasoning", ctx: { active: true } });
  assert.equal(view.state.motion, "gather");
  view.tick(399);
  assert.equal(view.state.present, true);
  view.tick(1);
  assert.equal(view.state.present, false);
  view.set({ ctx: { active: false } });
  view.set({ ctx: { active: true } });
  assert.equal(view.state.present, false, "one request cannot gather or wait again after its first answer");
});

test("cancellation hides pending work or gather immediately, and reentry starts a fresh request", t => {
  fakeTime(t);
  const view = probe(t);
  view.tick(100);
  view.set({ ctx: { drawing: true } });
  view.set({ ctx: { active: false, cancelled: true } });
  assert.equal(view.state.present, false);
  assert.equal(view.state.motion, "read", "cancellation never starts gather");
  view.tick(2_000);
  assert.equal(view.state.present, false);
  view.set({ ctx: { active: true, cancelled: false, drawing: false } });
  assert.deepEqual(view.state, { motion: "read", present: true, reducedMotion: false });
  view.set({ ctx: { active: false, answerStarted: true } });
  assert.equal(view.state.motion, "gather");
  view.tick(100);
  view.set({ ctx: { cancelled: true } });
  assert.equal(view.state.present, false);
  view.tick(1_000);
  assert.equal(view.state.present, false);
});

test("a replacement request cancels old phase and gather timers", t => {
  fakeTime(t);
  const view = probe(t, { ctx: { active: true, requestKey: "a" } });
  view.tick(100);
  view.set({ phase: "reasoning" });
  view.tick(100);
  view.set({ phase: "reading", ctx: { requestKey: "b" } });
  view.tick(100);
  view.set({ pool: "batchCheck", phase: "queued" });
  view.tick(500);
  assert.equal(view.state.motion, "read", "the old request's 1600ms timer cannot run");
  view.tick(999);
  assert.equal(view.state.motion, "read");
  view.tick(1);
  assert.equal(view.state.motion, "orbit");
  view.set({ ctx: { active: false, answerStarted: true } });
  view.tick(100);
  view.set({ pool: "solve", phase: "reading", ctx: { active: true, answerStarted: false, requestKey: "c" } });
  view.tick(600);
  assert.equal(view.state.present, true, "the old gather cannot unmount the replacement");
  assert.equal(view.state.motion, "read");
});

test("reduced motion uses current static dots and removes answer paint without a delay", t => {
  fakeTime(t);
  reducedMotion = true;
  const view = probe(t);
  view.set({ phase: "reasoning", ctx: { liveStatus: true } });
  assert.deepEqual(view.state, { motion: "swap", present: true, reducedMotion: true });
  view.set({ ctx: { active: false, answerStarted: true } });
  assert.equal(view.state.present, false);
  view.tick(10_000);
  assert.equal(view.state.present, false);
});

test("changing reduced-motion preference cancels both the queued hold and gather paint", t => {
  fakeTime(t);
  const view = probe(t);
  view.tick(100);
  view.set({ ctx: { drawing: true } });
  act(() => { reducedMotion = true; mediaListeners.forEach(fn => fn()); });
  assert.equal(view.state.motion, "draw");
  act(() => { reducedMotion = false; mediaListeners.forEach(fn => fn()); });
  view.set({ ctx: { active: false, answerStarted: true } });
  assert.equal(view.state.present, true);
  act(() => { reducedMotion = true; mediaListeners.forEach(fn => fn()); });
  assert.equal(view.state.present, false);
  view.tick(2_000);
  assert.equal(view.state.present, false);
});

test("Strict Mode cleanup clears an outstanding hold timer on unmount", t => {
  fakeTime(t);
  const schedule = t.mock.method(globalThis, "setTimeout");
  const clear = t.mock.method(globalThis, "clearTimeout");
  const view = probe(t, {}, true);
  view.tick(100);
  view.set({ ctx: { drawing: true } });
  const timer = schedule.mock.calls.at(-1)?.result;
  assert.notEqual(timer, undefined);
  view.unmount();
  assert.ok(clear.mock.calls.some(call => call.arguments[0] === timer));
  view.tick(2_000);
  assert.equal(view.container.childElementCount, 0);
});

test("an answer clears a multi-phase queue immediately and no queued motion can return", t => {
  fakeTime(t);
  const view = probe(t, { phase: "preparing" });
  for (const phase of ["reading", "reasoning", "composing", "finalizing"]) {
    view.tick(100);
    view.set({ phase });
  }
  view.set({ ctx: { answerStarted: true } });
  assert.equal(view.state.motion, "gather");
  view.tick(600);
  assert.equal(view.state.present, false);
  view.tick(20_000);
  assert.equal(view.state.motion, "gather");
  assert.equal(view.state.present, false);
});

test("new phases replace the short tail without restarting the current hold", t => {
  fakeTime(t);
  const view = probe(t, { phase: "preparing" });
  view.set({ phase: "reading" });
  view.set({ phase: "reasoning" });
  view.tick(1600);
  assert.equal(view.state.motion, "think");
  view.tick(100);
  view.set({ phase: "reading" });
  view.set({ phase: "composing" });
  view.tick(1499);
  assert.equal(view.state.motion, "think");
  view.tick(1);
  assert.equal(view.state.motion, "chat");
  view.tick(10_000);
  assert.equal(view.state.motion, "chat");
});

function animatedDots(t: TestContext) {
  fakeTime(t);
  const updatePlaybackRate = t.mock.fn((_rate: number) => {});
  const animation = { currentTime: 1234, updatePlaybackRate };
  const proto = window.HTMLElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, "getAnimations");
  Object.defineProperty(proto, "getAnimations", { configurable: true, value: () => [animation] });
  t.after(() => {
    if (original) Object.defineProperty(proto, "getAnimations", original);
    else Reflect.deleteProperty(proto, "getAnimations");
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let mounted = true;
  const render = (motion: BounceMotion) => act(() => root.render(React.createElement(BounceDots, { motion })));
  const unmount = () => {
    if (!mounted) return;
    act(() => root.unmount());
    container.remove();
    mounted = false;
  };
  t.after(unmount);
  render("read");
  return { animation, updatePlaybackRate, render, unmount,
    tick(ms: number) { act(() => t.mock.timers.tick(ms)); },
    rates: () => updatePlaybackRate.mock.calls.map(call => call.arguments[0]),
  };
}

test("long waits alternate playback rate with fixed phase and restart the pace clock on motion changes", t => {
  const slow = 0.88;
  const paceMs = 10_000;
  const view = animatedDots(t);
  view.tick(paceMs - 1);
  assert.deepEqual(view.rates(), []);
  view.tick(1);
  assert.deepEqual(view.rates(), [slow]);
  view.tick(paceMs);
  assert.deepEqual(view.rates(), [slow, 1]);
  view.tick(paceMs);
  assert.equal(view.rates().at(-1), slow);
  assert.equal(view.animation.currentTime, 1234, "changing rate never rewrites animation time");
  view.render("think");
  assert.equal(view.rates().at(-1), 1, "old motion rate resets on cleanup");
  const count = view.rates().length;
  view.tick(paceMs - 1);
  assert.equal(view.rates().length, count);
  view.tick(1);
  assert.equal(view.rates().at(-1), slow);
  view.unmount();
  const stopped = view.rates().length;
  view.tick(paceMs * 2);
  assert.equal(view.rates().length, stopped, "unmount cancels all pace timers");
});

test("reduced motion and gather do not run pace timers", t => {
  reducedMotion = true;
  const view = animatedDots(t);
  view.tick(12_000);
  assert.deepEqual(view.rates(), []);
  act(() => { reducedMotion = false; mediaListeners.forEach(fn => fn()); });
  view.tick(10_000);
  assert.equal(view.rates().at(-1), 0.88);
  act(() => { reducedMotion = true; mediaListeners.forEach(fn => fn()); });
  const count = view.rates().length;
  view.tick(12_000);
  assert.equal(view.rates().length, count);
  act(() => { reducedMotion = false; mediaListeners.forEach(fn => fn()); });
  view.render("gather");
  const gathered = view.rates().length;
  view.tick(12_000);
  assert.equal(view.rates().length, gathered, "gather remains a single 600ms CSS exit");
});

test("BounceDots 默认把 CSS 循环拉到 4s，减轻等待时晃眼", () => {
  assert.match(renderToStaticMarkup(React.createElement(BounceDots)), /--msc-bounce-t:\s*4s/);
});
