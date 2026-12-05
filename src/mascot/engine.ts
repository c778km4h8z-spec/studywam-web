export type MascotPose = "idle" | "curious" | "thinking";
export type Spring = Readonly<{ position: number; velocity: number }>;
export type MascotState = Readonly<{
  elapsed: number;
  pose: MascotPose;
  tilt: Spring;
  lift: Spring;
  gaze: Spring;
}>;

export const POSE_INTERVAL_MS = 1200;
const poses: readonly MascotPose[] = ["idle", "idle", "idle", "curious", "idle", "idle", "thinking", "idle"];
const targets = {
  idle: { tilt: 0, lift: 0, gaze: 0 },
  curious: { tilt: -5, lift: -1.5, gaze: 1.8 },
  thinking: { tilt: 3, lift: -0.5, gaze: -1.3 },
} as const;

export function createMascotState(): MascotState {
  return { elapsed: 0, pose: "idle", tilt: { position: 0, velocity: 0 }, lift: { position: 0, velocity: 0 }, gaze: { position: 0, velocity: 0 } };
}

/** Semi-implicit integration, bounded to 64ms with substeps of at most 8ms. */
export function stepSpring(spring: Spring, target: number, deltaMs: number): Spring {
  let remaining = Number.isFinite(deltaMs) ? Math.max(0, Math.min(deltaMs, 64)) / 1000 : 0;
  let { position, velocity } = spring;
  while (remaining > 0) {
    const step = Math.min(remaining, 0.008);
    velocity += (180 * (target - position) - 24 * velocity) * step;
    position += velocity * step;
    remaining -= step;
  }
  if (Math.abs(target - position) < 0.0001 && Math.abs(velocity) < 0.0001) return { position: target, velocity: 0 };
  return { position, velocity };
}

export function advanceMascot(state: MascotState, deltaMs: number, reducedMotion = false): MascotState {
  if (reducedMotion) return createMascotState();
  const delta = Number.isFinite(deltaMs) ? Math.max(0, deltaMs) : 0;
  const cycleDuration = poses.length * POSE_INTERVAL_MS;
  const elapsed = (state.elapsed + delta % cycleDuration) % cycleDuration;
  const pose = poses[Math.floor(elapsed / POSE_INTERVAL_MS)];
  const target = targets[pose];
  return {
    elapsed, pose,
    tilt: stepSpring(state.tilt, target.tilt, delta),
    lift: stepSpring(state.lift, target.lift, delta),
    gaze: stepSpring(state.gaze, target.gaze, delta),
  };
}
