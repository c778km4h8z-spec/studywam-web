import test from "node:test";
import assert from "node:assert/strict";
import { advanceMascot, createMascotState, POSE_INTERVAL_MS, stepSpring } from "../src/mascot/engine.ts";

test("mascot starts as a complete static idle pose", () => {
  const state = createMascotState();
  assert.equal(state.pose, "idle");
  assert.equal(state.elapsed, 0);
  for (const spring of [state.tilt, state.lift, state.gaze]) assert.deepEqual(spring, { position: 0, velocity: 0 });
});

test("1200ms state slots keep idle dominant and include both expressive poses", () => {
  let state = createMascotState();
  const poses = [state.pose];
  for (let index = 1; index < 8; index++) {
    state = advanceMascot(state, POSE_INTERVAL_MS);
    poses.push(state.pose);
  }
  assert.deepEqual(poses, ["idle", "idle", "idle", "curious", "idle", "idle", "thinking", "idle"]);
  assert.equal(advanceMascot(state, POSE_INTERVAL_MS).elapsed, 0);
});

test("pose transitions respect exact boundaries and skip elapsed cycles deterministically", () => {
  const before = advanceMascot(createMascotState(), 3 * POSE_INTERVAL_MS - 1);
  assert.equal(before.pose, "idle");
  assert.equal(advanceMascot(before, 1).pose, "curious");
  assert.equal(advanceMascot(createMascotState(), 80 * POSE_INTERVAL_MS + 3600).pose, "curious");
});

test("invalid or negative elapsed time cannot move the state clock backwards", () => {
  const state = advanceMascot(createMascotState(), 3600);
  for (const delta of [-200, NaN, Infinity, -Infinity]) assert.deepEqual(advanceMascot(state, delta), state);
});

test("spring converges to its target and comes to rest", () => {
  let spring = { position: -4, velocity: 12 };
  for (let index = 0; index < 600; index++) spring = stepSpring(spring, 3, 16);
  assert.deepEqual(spring, { position: 3, velocity: 0 });
});

test("spring clamps long frames and remains finite over repeated stalls", () => {
  const initial = { position: 0, velocity: 0 };
  assert.deepEqual(stepSpring(initial, -5, 1_000_000), stepSpring(initial, -5, 64));
  let spring = initial;
  for (let index = 0; index < 500; index++) {
    spring = stepSpring(spring, index % 2 ? 3 : -5, 10_000);
    assert.ok(Number.isFinite(spring.position) && Number.isFinite(spring.velocity));
    assert.ok(Math.abs(spring.position) < 10);
  }
});

test("reduced motion clears pose, clock and velocities, then resumes from idle", () => {
  const moving = advanceMascot(createMascotState(), 3600);
  assert.notEqual(moving.tilt.velocity, 0);
  const reduced = advanceMascot(moving, 9999, true);
  assert.deepEqual(reduced, createMascotState());
  assert.deepEqual(advanceMascot(reduced, 100_000, true), reduced);
  assert.equal(advanceMascot(reduced, 1200).pose, "idle");
});
