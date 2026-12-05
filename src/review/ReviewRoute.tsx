import { useEffect, useRef } from "react";
import BrandLoadingState from "../app/BrandLoadingState.tsx";
import { reviewChatCopy } from "../copy/reviewChat.ts";

export type ReviewRouteProps = {
  /** Opens the teacher page and starts today's review in the conversation (waits for the study data when it is still loading). */
  onOpen: () => void;
};

/**
 * `/review` (F19 R3, plan D-2): the review page is gone from the sidebar and the review runs in the teacher conversation. The address
 * stays for old links, bookmarks and buttons: it hands over to the teacher page once and shows a short loading line meanwhile.
 */
export default function ReviewRoute(props: ReviewRouteProps) {
  const opened = useRef(false);
  const open = useRef(props.onOpen);
  open.current = props.onOpen;
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    open.current();
  }, []);
  return <BrandLoadingState message={reviewChatCopy.routeOpening} />;
}
