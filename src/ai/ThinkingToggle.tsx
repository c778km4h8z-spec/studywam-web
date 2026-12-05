import { Brain } from "lucide-react";
import { thinkingCopy as copy } from "../copy/thinking.ts";
import { useThinkingChoice } from "./thinkingPreference.ts";

/** 提问区里的深度思考开关。只影响之后发送的回合；已发出的回合按发送时的选择执行。 */
export default function ThinkingToggle() {
  const [enabled, setEnabled] = useThinkingChoice();
  const hint = enabled ? copy.onHint : copy.offHint;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      className={`msc-thinking-toggle${enabled ? " is-on" : ""}`}
      title={hint}
      aria-label={copy.label}
      aria-description={hint}
      onClick={() => setEnabled(!enabled)}
    >
      <Brain size={14} aria-hidden="true" />
      <span className="msc-thinking-toggle-label">{copy.label}</span>
    </button>
  );
}
