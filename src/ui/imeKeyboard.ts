/**
 * 输入法（中文 / 日文等）拼字期间的按键守卫。
 *
 * 只看 `isComposing` 不够：Safari（含 iPad / iPhone）在选字上屏那一下派发的
 * keydown 里 `isComposing` 已经是 false，但 `keyCode` 仍是 229。不把 229 一起
 * 排除，按回车选字就会被当成"发送"或"保存"。
 */
export type ImeKeyEvent = {
  key: string;
  shiftKey?: boolean;
  keyCode?: number;
  nativeEvent: { isComposing?: boolean };
};

/** 这次按键属于输入法拼字过程，不应触发任何快捷操作。 */
export function isImeComposingKey(event: ImeKeyEvent): boolean {
  return event.nativeEvent.isComposing === true || event.keyCode === 229;
}

/** Enter 提交：不按 Shift、也不在输入法拼字中。 */
export function isSubmitEnter(event: ImeKeyEvent): boolean {
  return event.key === "Enter" && !event.shiftKey && !isImeComposingKey(event);
}

/** composer 组字中的视觉提示类名（底边淡墨线，回车暂不会发送）。 */
export const IME_COMPOSING_CLASS = "is-ime-composing";
