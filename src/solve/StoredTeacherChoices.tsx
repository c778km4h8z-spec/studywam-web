import { useState } from "react";
import { Check } from "lucide-react";
import { storedTeacherChoicesFrom, type TeacherChoiceAction } from "../../shared/teacherTools.ts";
import { teacherChoicesCopy as copy } from "../copy/teacherChoices.ts";
import { useTeacherTurn } from "../teacherTools/teacherTurnStore.ts";
import type { TeacherChoicePick } from "../teacherTools/storedChoices.ts";
import "./teacherToolActions.css";

/**
 * The options a teacher reply came with, read from the saved message (F19 R3, plan D-5), so they are still there after a reload or
 * from history. The chosen one is marked and the others are greyed. A card nobody chose yet can still be tapped only on the latest
 * reply (`live`); on older replies it is greyed. While the reply's own live buttons are on screen (TeacherToolActions, right after
 * the answer streamed in) this shows nothing, so there is never a second set.
 */
export default function StoredTeacherChoices({ message, live, onChoose }: {
  message: { id?: string; role?: string; choices?: unknown };
  live: boolean;
  onChoose?: (label: string, action?: TeacherChoiceAction, pick?: TeacherChoicePick) => void;
}) {
  const liveTurn = useTeacherTurn(message.id);
  const [taken, setTaken] = useState(false);
  const choices = message.role === "assistant" ? storedTeacherChoicesFrom(message.choices) : null;
  if (!choices || !message.id) return null;
  const chosen = choices.chosen;
  if (chosen === undefined && liveTurn?.choices) return null;
  const tappable = chosen === undefined && live && !taken && Boolean(onChoose);
  const messageId = message.id;
  return (
    <div className="msc-teacher-follow msc-teacher-choices is-stored" role="group" aria-label={tappable ? copy.choicesLabel : copy.chosenLabel}>
      {choices.question && <p>{choices.question}</p>}
      {choices.options.map((option, index) => (
        <button
          key={option.id ?? index}
          type="button"
          className={`msc-btn msc-btn-secondary msc-btn-sm${index === chosen ? " is-chosen" : ""}`}
          disabled={!tappable}
          aria-pressed={chosen === undefined ? undefined : index === chosen}
          {...(option.action ? { "data-choice-action": option.action } : {})}
          onClick={() => {
            if (!tappable || !onChoose) return;
            setTaken(true);
            onChoose(option.label, option.action, { messageId, index });
          }}
        >
          {index === chosen && <Check size={13} aria-hidden="true" />}
          {option.label}
          {index === chosen && <span className="msc-teacher-choice-mark">{copy.chosen}</span>}
        </button>
      ))}
    </div>
  );
}
