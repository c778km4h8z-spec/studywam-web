import test from "node:test";
import assert from "node:assert/strict";
import { startMascotAnimation, type MascotAnimationEnvironment } from "../src/mascot/animation.ts";
import { createMascotState, type MascotState } from "../src/mascot/engine.ts";

function harness(reduced = false, hidden = false) {
  const motionListeners = new Set<() => void>();
  const visibilityListeners = new Set<() => void>();
  const motion = {
    matches: reduced,
    addEventListener: (_type: string, listener: () => void) => motionListeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => motionListeners.delete(listener),
  };
  const visibility = {
    hidden,
    addEventListener: (_type: string, listener: () => void) => visibilityListeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => visibilityListeners.delete(listener),
  };
  const frames = new Map<number, (timestamp: number) => void>();
  const paints: MascotState[] = [];
  let nextHandle = 0;
  let requests = 0;
  const environment: MascotAnimationEnvironment = {
    requestFrame: callback => { requests++; frames.set(++nextHandle, callback); return nextHandle; },
    cancelFrame: handle => { frames.delete(handle); },
    motion: motion as unknown as MascotAnimationEnvironment["motion"],
    visibility: visibility as unknown as MascotAnimationEnvironment["visibility"],
  };
  const stop = startMascotAnimation(environment, state => paints.push(state));
  return {
    frames, paints, stop, motionListeners, visibilityListeners,
    requests: () => requests,
    frame: (time: number) => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(callback => callback(time));
    },
    reduce: (value: boolean) => { motion.matches = value; motionListeners.forEach(listener => listener()); },
    hide: (value: boolean) => { visibility.hidden = value; visibilityListeners.forEach(listener => listener()); },
  };
}

test("initial reduced motion renders static idle without requesting RAF", () => {
  const h = harness(true);
  assert.deepEqual(h.paints, [createMascotState()]);
  assert.equal(h.requests(), 0);
  assert.equal(h.frames.size, 0);
  h.stop();
});

test("normal animation owns a single RAF and starts with a zero delta", () => {
  const h = harness();
  assert.equal(h.frames.size, 1);
  h.frame(100);
  assert.equal(h.paints.at(-1)?.elapsed, 0);
  h.frame(3700);
  assert.equal(h.paints.at(-1)?.pose, "curious");
  assert.equal(h.frames.size, 1);
  h.stop();
});

test("live reduced-motion changes cancel RAF, clear springs and can resume", () => {
  const h = harness();
  h.frame(0);
  h.frame(3600);
  assert.notEqual(h.paints.at(-1)?.tilt.velocity, 0);
  h.reduce(true);
  assert.equal(h.frames.size, 0);
  assert.deepEqual(h.paints.at(-1), createMascotState());
  const requests = h.requests();
  h.hide(true);
  h.hide(false);
  assert.equal(h.requests(), requests);
  h.reduce(false);
  assert.equal(h.frames.size, 1);
  h.frame(999_999);
  assert.deepEqual(h.paints.at(-1), createMascotState());
  h.stop();
});

test("hidden page pauses and resumes without integrating hidden elapsed time", () => {
  const h = harness();
  h.frame(100);
  h.frame(3700);
  const paused = h.paints.at(-1);
  h.hide(true);
  assert.equal(h.frames.size, 0);
  h.hide(false);
  assert.equal(h.frames.size, 1);
  h.frame(1_000_000);
  assert.deepEqual(h.paints.at(-1), paused);
  h.stop();
});

test("initially hidden page schedules only after becoming visible", () => {
  const h = harness(false, true);
  assert.equal(h.requests(), 0);
  h.hide(false);
  assert.equal(h.frames.size, 1);
  h.stop();
});

test("unmount cancels pending RAF and detaches both listeners, including stale callbacks", () => {
  const h = harness();
  const staleFrame = [...h.frames.values()][0];
  h.stop();
  h.stop();
  const paints = h.paints.length;
  assert.equal(h.frames.size, 0);
  assert.equal(h.motionListeners.size, 0);
  assert.equal(h.visibilityListeners.size, 0);
  staleFrame(5000);
  h.reduce(true);
  h.hide(false);
  assert.equal(h.frames.size, 0);
  assert.equal(h.paints.length, paints);
});
