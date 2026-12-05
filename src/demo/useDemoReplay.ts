import { useEffect, useReducer, useSyncExternalStore } from "react";
import { useReducedMotion } from "../ui/usePresence.ts";
import { DEMO_BEAT_MS, initialDemoReplay, reduceDemoReplay, type DemoReplayAction } from "./replay.ts";

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};

export default function useDemoReplay(total: number) {
  const reduced = useReducedMotion();
  const visiblePage = useSyncExternalStore(subscribeVisibility, () => document.visibilityState !== "hidden", () => false);
  const [state, dispatch] = useReducer((current: ReturnType<typeof initialDemoReplay>, action: DemoReplayAction) => {
    const next = reduceDemoReplay(current, action, total);
    return action === "restart" && reduced ? { ...next, playing: false } : next;
  }, reduced, initialDemoReplay);
  const complete = state.visible >= total;

  useEffect(() => {
    if (reduced) dispatch("reduce");
  }, [reduced]);
  useEffect(() => {
    if (!state.playing || complete || !visiblePage) return;
    const timer = window.setTimeout(() => dispatch("advance"), DEMO_BEAT_MS);
    return () => window.clearTimeout(timer);
  }, [state.playing, state.visible, complete, visiblePage]);
  return { ...state, complete, dispatch };
}
