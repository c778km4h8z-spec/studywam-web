import { useEffect, useRef, type CSSProperties } from "react";
import { useReducedMotion } from "./usePresence.ts";
import type { BounceMotion } from "./bounceMotion.ts";

const BOUNCE_LOOP_SECONDS = "4s";
const BOUNCE_PACE_INTERVAL_MS = 10_000;
const BOUNCE_PACE_SLOW_RATE = 0.88;

/** Decorative motion; the adjacent status text supplies the accessible description. */
export default function BounceDots({ size = "sm", motion = "think" }: { size?: "sm" | "md"; motion?: BounceMotion }) {
  const host = useRef<HTMLSpanElement>(null);
  const reducedMotion = useReducedMotion();
  useEffect(() => {
    if (reducedMotion || motion === "gather" || !host.current?.getAnimations) return;
    const animations = host.current.getAnimations({ subtree: true });
    // updatePlaybackRate preserves currentTime; CSS durations and delays stay fixed.
    // Older engines keep the base CSS loop when this API is unavailable.
    const supported = animations.filter(animation => typeof animation.updatePlaybackRate === "function");
    if (!supported.length) return;
    let slow = false;
    const changeRate = () => {
      slow = !slow;
      for (const animation of supported) animation.updatePlaybackRate(slow ? BOUNCE_PACE_SLOW_RATE : 1);
      timer = setTimeout(changeRate, BOUNCE_PACE_INTERVAL_MS);
    };
    let timer = setTimeout(changeRate, BOUNCE_PACE_INTERVAL_MS);
    return () => {
      clearTimeout(timer);
      for (const animation of supported) animation.updatePlaybackRate(1);
    };
  }, [motion, reducedMotion]);
  return (
    <span
      ref={host}
      className={`msc-bounce msc-bounce-${size}`}
      data-motion={motion}
      aria-hidden="true"
      style={{ "--msc-bounce-t": BOUNCE_LOOP_SECONDS } as CSSProperties}
    >
      <span className="msc-bounce-ball"><i /></span>
      <span className="msc-bounce-ball"><i /></span>
      <span className="msc-bounce-ball"><i /></span>
      {motion === "draw" && (
        <svg className="msc-bounce-trace" viewBox="0 0 27 20" aria-hidden="true">
          <path d="M3.5 16.5 Q13.5 -7.5 23.5 16.5" />
        </svg>
      )}
    </span>
  );
}
