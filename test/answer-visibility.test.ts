import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { observeAnswerVisibility } from "../src/ai/answerVisibility.ts";
import { createStudyTiming, type StudyTimingEvent } from "../shared/studyTiming.ts";

test("P5 visible-frame waits for the correct DOM, visible viewport and two frames; abort cleans up", async () => {
  const dom = new JSDOM('<body><div data-study-message-id="other">旧正文</div><div data-study-message-id="reply"></div></body>', { pretendToBeVisual: true });
  const frames = new Map<number, FrameRequestCallback>(); let seq = 0;
  const values = { document: dom.window.document, MutationObserver: dom.window.MutationObserver,
    innerHeight: 800, innerWidth: 400, getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: (cb: FrameRequestCallback) => { frames.set(++seq, cb); return seq; },
    cancelAnimationFrame: (id: number) => { frames.delete(id); } };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(values)) { previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, value }); }
  const events: StudyTimingEvent[] = [];
  const timing = createStudyTiming({ runtime: "browser", sink: e => events.push(e) });
  const signal = new AbortController();
  const cleanup = observeAnswerVisibility(timing, "reply", signal.signal);
  const tick = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach(cb => cb(1)); };
  try {
    tick(); assert.equal(events.length, 0);
    const el = dom.window.document.querySelector<HTMLElement>('[data-study-message-id="reply"]')!;
    let top = 900;
    el.getClientRects = () => [{ x: 0 }] as any;
    el.getBoundingClientRect = () => ({ top, bottom: top + 40, left: 0, right: 200 }) as DOMRect;
    el.textContent = "新正文"; await Promise.resolve(); tick();
    assert.equal(events.length, 0, "offscreen answer is not visible");
    top = 100; dom.window.document.dispatchEvent(new dom.window.Event("scroll")); tick();
    assert.equal(events.length, 0, "one rAF alone is not paint evidence");
    tick(); assert.equal(events[0]?.stage, "first_visible_frame"); assert.equal(frames.size, 0);
    const stop = new AbortController(); observeAnswerVisibility(timing, "never", stop.signal);
    stop.abort(); assert.equal(frames.size, 0);
  } finally {
    cleanup();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
