import { ChevronDown } from "lucide-react";
import Presence, { MotionButton } from "./Presence.tsx";
import { uiCopy } from "../copy/ui.ts";

/** The floating "back to latest" button; put it in a `position: relative` box next to the scroller. */
export default function JumpToLatestButton({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  return <Presence>{visible && (
    <MotionButton type="button" className="msc-jump-to-latest" aria-label={uiCopy.jumpToLatest} title={uiCopy.jumpToLatest} onClick={onClick}>
      <ChevronDown size={20} aria-hidden="true" />
    </MotionButton>
  )}</Presence>;
}
