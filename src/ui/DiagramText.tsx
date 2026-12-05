import { Fragment, type ReactNode } from "react";
import { extractDiagram } from "../../shared/diagramSpec.ts";
import { restoreLiveDiagramMarkers } from "../../shared/diagramMessage.ts";
import DiagramCard from "./DiagramCard.tsx";

/** 先把流式标记和已保存的图位置还原成片段，再交给富文本 / KaTeX 渲染文字部分。 */
export default function DiagramText({ text, diagrams, studentText, onRedraw, streaming = true, renderText }: {
  text: string;
  diagrams?: unknown;
  studentText?: string;
  onRedraw?: () => void;
  streaming?: boolean;
  renderText: (text: string) => ReactNode;
}) {
  const source = restoreLiveDiagramMarkers(text, diagrams);
  const closedCards = Array.isArray(diagrams) ? diagrams.filter(card => card && !card.pending) : [];
  let closedIndex = 0;
  return (
    <>
      {extractDiagram(source).map((fragment, i) => {
        const card = fragment.kind === "diagram" && fragment.closed ? closedCards[closedIndex++] : undefined;
        return (
        <Fragment key={i}>
          {fragment.kind === "text"
            ? renderText(fragment.text)
            // 停止生成后不再显示半截图的「正在画」占位。
            : !fragment.closed && !streaming
              ? null
              : <DiagramCard fragment={fragment} studentText={studentText} onRedraw={onRedraw}
                  failedTitle={card?.rejected === true && typeof card.failedTitle === "string" ? card.failedTitle : undefined} />}
        </Fragment>
      ); })}
    </>
  );
}
