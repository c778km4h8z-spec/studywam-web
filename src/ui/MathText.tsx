import { memo, useEffect, useLayoutEffect, useRef } from "react";
import DiagramText from "./DiagramText.tsx";
import { containsMarkdownSyntax, containsMathSyntax, renderRichTextBlocks } from "./mathText.ts";
import { ensureKatexCssLoaded } from "./katexCss.ts";
import { syncRichTextBlocks } from "./richTextBlocksDom.ts";

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function RichTextBlocks({ blocks, hasMath }: { blocks: readonly string[]; hasMath: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  // React 只负责第一次写入 innerHTML；之后由 syncRichTextBlocks 按块更新。
  // __html 始终传同一个初始字符串，React 不会再整段替换。
  const initialHtml = useRef<string | null>(null);
  if (initialHtml.current === null) initialHtml.current = blocks.join("");
  const rendered = useRef<readonly string[]>(blocks);
  useIsomorphicLayoutEffect(() => {
    const container = ref.current;
    if (!container || rendered.current === blocks) return;
    syncRichTextBlocks(container, rendered.current, blocks);
    rendered.current = blocks;
  }, [blocks]);
  return (
    <div
      ref={ref}
      className={`msc-richtext${hasMath ? " has-math" : ""}`}
      dangerouslySetInnerHTML={{ __html: initialHtml.current }}
    />
  );
}

const PlainMathText = memo(function PlainMathText({ text }: { text: unknown }) {
  const source = String(text ?? "");
  const hasMath = containsMathSyntax(source);
  if (!hasMath && !containsMarkdownSyntax(source)) return <>{source}</>;
  if (hasMath) ensureKatexCssLoaded();
  return <RichTextBlocks blocks={renderRichTextBlocks(source)} hasMath={hasMath} />;
});

function MathText({text}:{text:unknown}) {
  const source=String(text??"");
  return source.includes("<") ? <DiagramText text={source} renderText={part=><PlainMathText text={part}/>}/> : <PlainMathText text={source}/>;
}

export default memo(MathText);
