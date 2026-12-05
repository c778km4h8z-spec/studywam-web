import { createElement, useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  Check,
  Trash2,
  X,
} from "lucide-react";
import "mathlive";
import "mathlive/fonts.css";
import {
  renderRichTextEditorHtml,
  normalizeVisualMathExpression,
  replaceMathSegmentAt,
  unwrapMathSegment,
  wrapMathSegment,
} from "./mathText.ts";
import { ensureKatexCssLoaded } from "./katexCss.ts";
import { mathEditorCopy } from "../copy/mathEditor.ts";
import { mathTokenAtCaret } from "./mathTokenCaret.ts";
import { isImeComposingKey } from "./imeKeyboard.ts";

type ActiveMath = {
  index: number;
  source: string;
};

type MathfieldElementLike = HTMLElement & {
  value: string;
  focus: (options?: FocusOptions) => void;
};

type VisualMathEditorProps = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  ariaLabel?: string;
};

function renderEditorHtml(source: string): string {
  const html = renderRichTextEditorHtml(source);
  if (html.includes('class="katex')) ensureKatexCssLoaded();
  return html;
}

function serializeNode(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue || "";
  if (node.nodeType !== 1) return "";

  const element = node as HTMLElement;
  const mathSource = element.getAttribute("data-wam-math-source");
  if (mathSource !== null) return mathSource;

  const tagName = element.tagName;
  if (tagName === "BR") return "\n";

  const content = Array.from(element.childNodes).map(serializeNode).join("");
  if (tagName === "STRONG") return `**${content}**`;
  if (tagName === "EM") return `*${content}*`;
  if (tagName === "LI") {
    const marker = element.parentElement?.tagName === "OL" ? "1. " : "- ";
    return `${marker}${content}\n`;
  }
  if (tagName === "P" || element.classList.contains("msc-richtext-heading")) {
    const marker = element.classList.contains("msc-richtext-heading") ? "# " : "";
    return `${marker}${content}\n\n`;
  }
  if (tagName === "DIV") return `${content}\n`;
  if (tagName === "IMG") return element.getAttribute("alt") || "";
  return content;
}

function serializeEditor(root: HTMLElement): string {
  return Array.from(root.childNodes)
    .map(serializeNode)
    .join("")
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export default function VisualMathEditor({
  id,
  value,
  onChange,
  disabled = false,
  autoFocus = false,
  placeholder = mathEditorCopy.placeholder,
  ariaLabel = mathEditorCopy.ariaLabel,
}: VisualMathEditorProps) {
  const source = String(value ?? "");
  const editorRef = useRef<HTMLDivElement>(null);
  const formulaFieldRef = useRef<MathfieldElementLike | null>(null);
  const renderedSourceRef = useRef(source);
  const [initialHtml] = useState(() => renderEditorHtml(source));
  const [activeMath, setActiveMath] = useState<ActiveMath | null>(null);
  const [mathDraft, setMathDraft] = useState("");
  const formulaEditorId = `visual-math-formula-${useId().replace(/:/g, "")}`;

  useEffect(() => {
    const nextSource = String(value ?? "");
    if (nextSource === renderedSourceRef.current) return;
    renderedSourceRef.current = nextSource;
    if (editorRef.current) {
      editorRef.current.innerHTML = renderEditorHtml(nextSource);
    }
    setActiveMath(null);
  }, [value]);

  useEffect(() => {
    if (autoFocus) editorRef.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  const handleInput = () => {
    if (!editorRef.current) return;
    const nextSource = serializeEditor(editorRef.current);
    renderedSourceRef.current = nextSource;
    onChange(nextSource);
  };

  const openMathToken = (token: Element | null | undefined): boolean => {
    if (!(token instanceof HTMLElement) || !editorRef.current?.contains(token)) return false;
    const index = Number(token.getAttribute("data-wam-math-index"));
    const mathSource = token.getAttribute("data-wam-math-source") || "";
    if (!Number.isInteger(index) || index < 0 || !mathSource) return false;
    setActiveMath({ index, source: mathSource });
    setMathDraft(normalizeVisualMathExpression(unwrapMathSegment(mathSource).expression));
    return true;
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as Element | null;
    openMathToken(target?.closest?.("[data-wam-math-source]"));
  };

  // Keyboard users open a formula by pressing Enter with the caret right next to it (audit: accessibility).
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposingKey(event)) return;
    if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || disabled) return;
    if (openMathToken(mathTokenAtCaret(editorRef.current))) event.preventDefault();
  };

  useEffect(() => {
    if (!activeMath) return;
    const field = formulaFieldRef.current;
    if (!field) return;
    const expression = normalizeVisualMathExpression(unwrapMathSegment(activeMath.source).expression);
    if (field.value !== expression) field.value = expression;
    setMathDraft(expression);
    field.focus({ preventScroll: true });
  }, [activeMath]);

  // Closing the formula editor puts focus back in the text, right after the formula, so keyboard users are not lost.
  const closeMathEditor = () => {
    const index = activeMath?.index;
    setActiveMath(null);
    setMathDraft("");
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus({ preventScroll: true });
    const token = index === undefined ? null : editor.querySelector(`[data-wam-math-index="${index}"]`);
    const selection = typeof window !== "undefined" ? window.getSelection() : null;
    if (token && selection) {
      const range = document.createRange();
      range.setStartAfter(token);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  const applyMath = (draft = mathDraft) => {
    if (!activeMath) return;
    const nextExpression = normalizeVisualMathExpression(String(draft ?? ""));
    const nextSource = replaceMathSegmentAt(
      renderedSourceRef.current,
      activeMath.index,
      nextExpression ? wrapMathSegment(nextExpression, activeMath.source) : "",
    );
    renderedSourceRef.current = nextSource;
    if (editorRef.current) {
      editorRef.current.innerHTML = renderEditorHtml(nextSource);
    }
    onChange(nextSource);
    closeMathEditor();
  };

  const handleFormulaInput = () => {
    const field = formulaFieldRef.current;
    if (!field) return;
    const expression = normalizeVisualMathExpression(field.value || "");
    if (field.value !== expression) field.value = expression;
    setMathDraft(expression);
  };

  return (
    <div className="msc-visual-math-editor-shell">
      <div
        ref={editorRef}
        id={id}
        className="msc-visual-math-editor"
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-label={ariaLabel}
        aria-multiline="true"
        aria-disabled={disabled || undefined}
        data-placeholder={placeholder}
        dangerouslySetInnerHTML={{ __html: initialHtml }}
        onInput={handleInput}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
      />
      {activeMath && (
        <section className="msc-visual-math-formula-editor" aria-label={mathEditorCopy.formulaSection}
          onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); closeMathEditor(); } }}>
          <div className="msc-visual-math-formula-heading">
            <span className="msc-label">{mathEditorCopy.formulaTitle}</span>
            <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={closeMathEditor}>
              <X size={14} aria-hidden="true" /> {mathEditorCopy.cancel}
            </button>
          </div>
          <p className="msc-meta msc-visual-math-formula-hint">
            {mathEditorCopy.formulaHint}
          </p>
          {createElement(
            "math-field",
            {
              ref: (element: MathfieldElementLike | null): void => {
                formulaFieldRef.current = element;
              },
              id: formulaEditorId,
              className: "msc-visual-math-formula-field",
              "aria-label": mathEditorCopy.formulaField,
              "math-virtual-keyboard-policy": "auto",
              "smart-fence": "on",
              "smart-mode": "on",
              "smart-superscript": "on",
              "default-mode": "math",
              contentEditable: !disabled,
              disabled: disabled || undefined,
              onInput: handleFormulaInput,
            },
            normalizeVisualMathExpression(unwrapMathSegment(activeMath.source).expression),
          )}
          <div className="msc-visual-math-formula-actions">
            <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={() => applyMath()} disabled={disabled}>
              <Check size={14} aria-hidden="true" /> {mathEditorCopy.apply}
            </button>
            <button
              type="button"
              className="msc-btn msc-btn-ghost msc-btn-sm"
              onClick={() => applyMath("")}
              disabled={disabled}
            >
              <Trash2 size={14} aria-hidden="true" /> {mathEditorCopy.deleteFormula}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
