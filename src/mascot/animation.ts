import { advanceMascot, createMascotState, type MascotState } from "./engine.ts";

export interface MascotAnimationEnvironment {
  requestFrame: (callback: (timestamp: number) => void) => number;
  cancelFrame: (handle: number) => void;
  motion: Pick<MediaQueryList, "matches" | "addEventListener" | "removeEventListener">;
  visibility: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;
}

/** Owns only animation resources; it never reads auth state or browser storage. */
export function startMascotAnimation(environment: MascotAnimationEnvironment, paint: (state: MascotState) => void): () => void {
  let state = createMascotState();
  let frame: number | null = null;
  let previousTime: number | null = null;
  let disposed = false;
  const canAnimate = () => !disposed && !environment.motion.matches && !environment.visibility.hidden;
  const cancel = () => {
    if (frame !== null) environment.cancelFrame(frame);
    frame = null;
    previousTime = null;
  };
  const schedule = () => {
    if (canAnimate() && frame === null) frame = environment.requestFrame(tick);
  };
  const tick = (timestamp: number) => {
    frame = null;
    if (!canAnimate()) return;
    const delta = previousTime === null ? 0 : Math.max(0, timestamp - previousTime);
    previousTime = timestamp;
    state = advanceMascot(state, delta);
    paint(state);
    schedule();
  };
  const onMotionChange = () => {
    if (disposed) return;
    cancel();
    state = createMascotState();
    paint(state);
    schedule();
  };
  const onVisibilityChange = () => {
    if (disposed) return;
    cancel();
    schedule();
  };
  environment.motion.addEventListener("change", onMotionChange);
  environment.visibility.addEventListener("visibilitychange", onVisibilityChange);
  paint(state);
  schedule();
  return () => {
    disposed = true;
    cancel();
    environment.motion.removeEventListener("change", onMotionChange);
    environment.visibility.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
