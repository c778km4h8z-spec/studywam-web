import { GraduationCap } from "lucide-react";
import { socraticTutorCopy as copy } from "../copy/socraticTutor.ts";
import { useSocraticTutorChoice } from "./socraticTutorPreference.ts";

export default function SocraticTutorToggle() {
  const [enabled, setEnabled] = useSocraticTutorChoice();
  const hint = enabled ? copy.onHint : copy.offHint;
  return <button type="button" role="switch" aria-checked={enabled}
    className={`msc-thinking-toggle${enabled ? " is-on" : ""}`}
    title={hint} aria-label={copy.label} aria-description={hint} onClick={() => setEnabled(!enabled)}>
    <GraduationCap size={14} aria-hidden="true" /><span className="msc-thinking-toggle-label">{copy.label}</span>
  </button>;
}
