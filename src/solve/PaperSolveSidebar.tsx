import PencilFrame from "../ui/PencilFrame.tsx";
import { paperSolveCopy as copy } from "../copy/paperSolve.ts";
import type { ReactNode } from "react";

/** 桌面右栏：只放「这道题」题目卡。 */
export default function PaperSolveSidebar({ problem }: { problem: ReactNode }) {
  return <aside className="paper-solve-sidebar">
    <section className="paper-sheet paper-question-card"><PencilFrame /><p className="paper-meta">{copy.question}</p>{problem}</section>
  </aside>;
}
