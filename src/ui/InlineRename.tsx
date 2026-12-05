import { Check, Loader2, Pencil, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import { normalizeInlineRenameValue } from "./inlineRename.ts";
import { isImeComposingKey } from "./imeKeyboard.ts";
import { uiCopy } from "../copy/ui.ts";

type Props = {
  value: string;
  ariaLabel: string;
  onSave: (value: string) => void | Promise<void>;
  maxLength?: number;
  normalizeValue?: (value: string) => string;
  renderValue?: (value: string) => ReactNode;
  /**
   * 受控编辑态：传了这个就不再渲染自带的铅笔触发按钮，编辑态完全由调用方
   * 决定何时打开（比如从一个外部的"⋯"菜单点"重命名"）。不传就是原来的
   * 自持状态、自带触发按钮，行为完全不变——错题本卡片的用法不受影响。
   */
  editing?: boolean;
  /** 受控模式下，保存成功或取消时调用，让调用方把 editing 收回 false。 */
  onRequestClose?: () => void;
  /** Fixed conversation header: focus without panning the document on iOS. */
  preventFocusScroll?: boolean;
};

export default function InlineRename({
  value,
  ariaLabel,
  onSave,
  maxLength = 24,
  normalizeValue = normalizeInlineRenameValue,
  renderValue,
  editing: controlledEditing,
  onRequestClose,
  preventFocusScroll = false,
}: Props) {
  const isControlled = typeof controlledEditing === "boolean";
  const [internalEditing, setInternalEditing] = useState(false);
  const editing = isControlled ? controlledEditing : internalEditing;
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const focusInput = useCallback((input: HTMLInputElement | null) => {
    if (input && preventFocusScroll) input.focus({ preventScroll: true });
  }, [preventFocusScroll]);
  const displayRef = useRef<HTMLSpanElement>(null);
  const lastDisplayWidthRef = useRef<number | undefined>(undefined);

  useLayoutEffect(() => {
    if (editing || !displayRef.current) return;
    lastDisplayWidthRef.current = Math.ceil(displayRef.current.getBoundingClientRect().width);
  }, [editing, value, renderValue]);

  // 受控模式没有 startEditing 可以顺手 setDraft(value)——editing 由外部的
  // "⋯"菜单直接翻成 true，这里补上同样的"进入编辑态就以当前值起草"。
  const previousEditingRef = useRef(editing);
  useEffect(() => {
    if (isControlled && editing && !previousEditingRef.current) {
      setDraft(value);
      setError("");
    }
    previousEditingRef.current = editing;
  }, [isControlled, editing, value]);

  const closeEditing = () => {
    if (isControlled) onRequestClose?.();
    else setInternalEditing(false);
  };

  const startEditing = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDraft(value);
    setError("");
    setInternalEditing(true);
  };

  const cancel = (event?: MouseEvent<HTMLButtonElement>) => {
    event?.preventDefault();
    event?.stopPropagation();
    if (saving) return;
    setDraft(value);
    setError("");
    closeEditing();
  };

  const save = async (event?: MouseEvent<HTMLButtonElement>) => {
    event?.preventDefault();
    event?.stopPropagation();
    if (saving) return;

    const next = normalizeValue(draft);
    if (!next) {
      setError(uiCopy.nameEmpty);
      return;
    }
    if (next === normalizeValue(value)) {
      setError("");
      closeEditing();
      return;
    }

    setSaving(true);
    setError("");
    try {
      await onSave(next);
      setDraft(next);
      closeEditing();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : uiCopy.nameSaveFailed);
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <span className="msc-inline-rename is-editing">
        <span
          className="msc-inline-rename-editor"
          style={lastDisplayWidthRef.current ? { minWidth: lastDisplayWidthRef.current } : undefined}
          onClick={(event) => event.stopPropagation()}
        >
          <input
            ref={focusInput}
            className="msc-inline-rename-input"
            value={draft}
            maxLength={maxLength}
            autoFocus={!preventFocusScroll}
            autoComplete="off"
            aria-label={ariaLabel}
            aria-busy={saving}
            disabled={saving}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // 输入法拼字中的回车 / Esc 是在选字或取消拼字，不能保存或退出。
              if (isImeComposingKey(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void save();
              } else if (event.key === "Escape") {
                event.preventDefault();
                cancel();
              }
            }}
          />
          <button
            type="button"
            className="msc-inline-rename-action is-save"
            aria-label={uiCopy.saveName}
            title={uiCopy.saveName}
            disabled={saving}
            onClick={save}
          >
            {saving ? <Loader2 size={13} className="msc-spin" aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className="msc-inline-rename-action"
            aria-label={uiCopy.cancelRename}
            title={uiCopy.cancel}
            disabled={saving}
            onClick={cancel}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </span>
        {error && <span className="msc-inline-rename-error" role="alert">{error}</span>}
      </span>
    );
  }

  return (
    <span className="msc-inline-rename">
      <span className="msc-inline-rename-display">
        <span ref={displayRef} className="msc-inline-rename-value" title={value}>{renderValue ? renderValue(value) : value}</span>
        {!isControlled && (
          <button
            type="button"
            className="msc-inline-rename-trigger"
            aria-label={uiCopy.renameLabel(ariaLabel)}
            title={uiCopy.rename}
            onClick={startEditing}
          >
            <Pencil size={13} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </span>
    </span>
  );
}
