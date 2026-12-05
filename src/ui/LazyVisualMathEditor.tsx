import { useEffect, useState, type ComponentProps, type ComponentType } from "react";
import { mathEditorCopy } from "../copy/mathEditor.ts";
import type VisualMathEditor from "./VisualMathEditor.tsx";

type EditorProps = ComponentProps<typeof VisualMathEditor>;
type EditorModule = { default: ComponentType<EditorProps> };
type EditorLoader = () => Promise<EditorModule>;

// A factory keeps the async boundary independently testable without changing
// the editor's public props or importing mathlive into the entry graph.
export function createLazyVisualMathEditor(load: EditorLoader) {
  return function LazyVisualMathEditor(props: EditorProps) {
    const [Editor, setEditor] = useState<ComponentType<EditorProps> | null>(null);
    const [focused, setFocused] = useState(false);
    const [composing, setComposing] = useState(false);

    useEffect(() => {
      let active = true;
      // Promise.resolve also catches a synchronously failing loader.
      void Promise.resolve().then(load).then((module) => {
        if (active) setEditor(() => module.default);
      }).catch((error: unknown) => {
        if (active) console.error("[math-editor] failed to load", error);
      });
      return () => { active = false; };
    }, []);

    if (Editor && !focused && !composing) {
      // The fallback already handled autoFocus. Never steal focus on upgrade.
      return <Editor {...props} autoFocus={false} />;
    }

    return (
      <textarea
        id={props.id}
        className="msc-input"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        disabled={props.disabled}
        autoFocus={props.autoFocus}
        placeholder={props.placeholder ?? mathEditorCopy.placeholder}
        aria-label={props.ariaLabel ?? mathEditorCopy.ariaLabel}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
      />
    );
  };
}

export default createLazyVisualMathEditor(() => import("./VisualMathEditor.tsx"));
