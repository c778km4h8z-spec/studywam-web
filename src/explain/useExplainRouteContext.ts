import { useLocation } from "react-router-dom";
import {
  EXPLAIN_ROUTE_STATE_KEY,
  explainTargetKey,
  normalizeExplainLaunchState,
  parseExplainTarget,
  type ExplainContextTarget,
  type ExplainLaunchState,
} from "./explainContext.ts";

/**
 * Read contextual explain's opaque route target without making the page own a
 * second navigation state. Query is only an addressable kind/id; the optional
 * Router state is accepted only when it names the same target.
 */
export default function useExplainRouteContext(): {
  target: ExplainContextTarget | null;
  launchState: ExplainLaunchState | null;
  key: string;
} {
  const location = useLocation();
  const queryTarget = parseExplainTarget(location.search);
  const state = normalizeExplainLaunchState(
    location.state && typeof location.state === "object"
      ? (location.state as Record<string, unknown>)[EXPLAIN_ROUTE_STATE_KEY]
      : null,
  );
  const target = queryTarget || state?.target || null;
  const launchState = state && target && explainTargetKey(state.target) === explainTargetKey(target)
    ? state
    : null;
  return { target, launchState, key: explainTargetKey(target) };
}

