import { useMemo } from 'react';
import { containsMarkdownSyntax, containsMathSyntax, renderRichTextHtml } from '../ui/mathText.ts';

/** Reuse the app's escaped rich text and trust-disabled KaTeX output, with native MathML display. */
export default function MathText({ text }: { text: unknown }) {
  const source = String(text ?? '');
  const html = useMemo(() => containsMathSyntax(source) || containsMarkdownSyntax(source)
    ? renderRichTextHtml(source) : null, [source]);
  return html === null ? <span className="mcp-plain-text">{source}</span>
    : <div className="mcp-math-text" dangerouslySetInnerHTML={{ __html: html }} />;
}
