import type { RouteRuntime } from "../../RouteContent.tsx";

/** `/review` hands over to the teacher page (F19 R3): the only thing it needs is how to start the review there. */
export type ReviewRouteContext = {
  onOpen: () => void;
};

export function buildReviewRouteProps({ onOpen }: ReviewRouteContext): RouteRuntime["review"] {
  return { onOpen };
}
