import { useLayoutEffect, useRef, useState } from "react";
import { motionForPhase, type BounceMotion, type BounceMotionContext } from "./bounceMotion.ts";
import type { StatusPool } from "./statusPhrases.ts";
import { useReducedMotion } from "./usePresence.ts";

export const BOUNCE_MINIMUM_MS = 1600;
export const BOUNCE_GATHER_MS = 600;

export type UseBounceMotionContext = BounceMotionContext & {
  /** Whether this request is still waiting; an answer can arrive as this becomes false. */
  active?: boolean;
  /** Explicit cancellation or failure takes precedence over an answer's exit paint. */
  cancelled?: boolean;
  /** Stable for one request; a replacement request can start before the previous exit ends. */
  requestKey?: string | number;
};

type Display = { motion: BounceMotion; present: boolean };
type Lifecycle = "idle" | "waiting" | "gathering" | "finished" | "cancelled";

/** Keep only the latest pending motion; only a real first answer starts terminal gather. */
export default function useBounceMotion(pool: StatusPool, phase: string, ctx: UseBounceMotionContext = {}) {
  const active = ctx.active ?? true;
  const answerStarted = ctx.answerStarted ?? false;
  const cancelled = ctx.cancelled ?? false;
  const desired = motionForPhase(pool, phase, ctx);
  const reducedMotion = useReducedMotion();
  const [display, setDisplay] = useState<Display>(() => ({
    motion: desired,
    present: active && !answerStarted && !cancelled,
  }));
  const session = useRef({
    requestKey: ctx.requestKey,
    wasActive: active,
    lifecycle: (cancelled ? "cancelled" : answerStarted ? "finished" : active ? "waiting" : "idle") as Lifecycle,
    motion: desired,
    present: active && !answerStarted && !cancelled,
    shownAt: Date.now(),
    gatherUntil: 0,
  });
  const generation = useRef(0);

  useLayoutEffect(() => {
    const current = session.current;
    const version = ++generation.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = (motion: BounceMotion, present: boolean) => {
      current.motion = motion;
      current.present = present;
      setDisplay(previous => previous.motion === motion && previous.present === present
        ? previous : { motion, present });
    };
    const schedule = (after: number, update: () => void) => {
      timer = setTimeout(() => {
        if (generation.current === version) update();
      }, Math.max(0, after));
    };
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (generation.current === version) generation.current++;
    };

    const newRequest = current.requestKey !== ctx.requestKey
      || (ctx.requestKey === undefined && !current.wasActive && active && !answerStarted && !cancelled);
    current.requestKey = ctx.requestKey;
    current.wasActive = active;
    if (newRequest) {
      current.lifecycle = "idle";
      current.gatherUntil = 0;
      current.shownAt = Date.now();
      publish(desired, false);
    }

    if (cancelled) {
      current.lifecycle = "cancelled";
      publish(current.motion, false);
      return cleanup;
    }

    if (answerStarted && current.lifecycle === "waiting") {
      if (reducedMotion) {
        current.lifecycle = "finished";
        publish("gather", false);
      } else {
        current.lifecycle = "gathering";
        current.gatherUntil = Date.now() + BOUNCE_GATHER_MS;
        publish("gather", true);
      }
    }

    if (current.lifecycle === "gathering") {
      const remaining = current.gatherUntil - Date.now();
      if (reducedMotion || remaining <= 0) {
        current.lifecycle = "finished";
        publish("gather", false);
      } else {
        schedule(remaining, () => {
          current.lifecycle = "finished";
          publish("gather", false);
        });
      }
      return cleanup;
    }

    if (!active && !answerStarted) {
      current.lifecycle = "cancelled";
      publish(current.motion, false);
      return cleanup;
    }

    if (answerStarted || current.lifecycle === "finished" || current.lifecycle === "cancelled") {
      current.lifecycle = answerStarted ? "finished" : current.lifecycle;
      publish(current.motion, false);
      return cleanup;
    }

    if (current.lifecycle === "idle") {
      current.lifecycle = "waiting";
      current.shownAt = Date.now();
      publish(desired, true);
    }
    if (reducedMotion) {
      current.shownAt = Date.now();
      publish(desired, true);
    } else if (desired !== current.motion) {
      // Effect cleanup drops the previous pending transition: at most one short tail.
      const remaining = BOUNCE_MINIMUM_MS - (Date.now() - current.shownAt);
      const change = () => {
        current.shownAt = Date.now();
        publish(desired, true);
      };
      if (remaining <= 0) change();
      else schedule(remaining, change);
    }
    return cleanup;
  }, [desired, active, answerStarted, cancelled, ctx.requestKey, reducedMotion]);

  return { ...display, reducedMotion };
}
