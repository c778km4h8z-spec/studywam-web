import { parseChoiceArguments } from "../../../shared/teacherToolText.ts";
export { parseChoiceArguments } from "../../../shared/teacherToolText.ts";

import type { ToolDefinition, ToolOutcome, ToolSession } from "../ai/toolLoop.ts";
import {
  CHOICE_ID_MAX, CHOICE_LABEL_MAX, CHOICE_OPTIONS_MAX, CHOICE_OPTIONS_MIN, CHOICE_QUESTION_MAX,
  PRESENT_CHOICES_TOOL, TEACHER_CHOICE_ACTIONS,
} from "../../../shared/teacherTools.ts";

/**
 * present_choices: the solo teacher offers 2–4 tappable options and then waits.
 * Free and Pro both get it. It does not read the plan, charge credits, or touch storage.
 * One success per answer. A second call returns already_presented and does not emit another card.
 * The definition is a frozen constant so the tool schema stays a stable prefix byte-for-byte.
 */

const DEFINITION: ToolDefinition = Object.freeze({
  type: "function",
  function: {
    name: PRESENT_CHOICES_TOOL,
    description: "Offer the learner 2 to 4 tappable choices, then stop this answer and wait. Call only when a short choice helps the current step. Never call it every turn. Write the question in the reply first. At most once per answer.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        question: { type: "string", maxLength: CHOICE_QUESTION_MAX, description: "Optional short line above the buttons. Omit it when the reply already asks." },
        options: {
          type: "array",
          minItems: CHOICE_OPTIONS_MIN,
          maxItems: CHOICE_OPTIONS_MAX,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              id: { type: "string", maxLength: CHOICE_ID_MAX, description: "Optional id. The learner never sees it." },
              label: { type: "string", maxLength: CHOICE_LABEL_MAX, description: "Button text. Tapping sends this exact text." },
              action: { type: "string", enum: [...TEACHER_CHOICE_ACTIONS], description: "Optional. start_review makes the page open today's review when the learner taps this option. Use it only as the rules say." },
            },
            required: ["label"],
          },
        },
      },
      required: ["options"],
    },
  },
});

export const CHOICE_TOOL_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([DEFINITION]);

const invalid = (): ToolOutcome => ({ forModel: { ok: false, rejected: "invalid_arguments" }, requiresContinuation: true });
const already = (): ToolOutcome => ({ forModel: { ok: false, rejected: "already_presented" }, endsAnswer: true });

/**
 * One card per answer. The session object is created per turn, so the flag does not leak into the next message.
 * `startReview` says whether a start_review option may be offered on this turn (items are due and no review is running);
 * the definitions stay the same either way, so the cached prefix does not move. Default: allowed.
 */
export function createChoiceToolSession({ startReview = true }: { startReview?: boolean } = {}): ToolSession {
  let presented = false;
  return {
    definitions: CHOICE_TOOL_DEFINITIONS,
    execute: (call) => {
      if (call.name !== PRESENT_CHOICES_TOOL) return Promise.resolve({ forModel: { ok: false, rejected: "unknown_tool" }, requiresContinuation: true });
      if (presented) return Promise.resolve(already());
      const choices = parseChoiceArguments(call.arguments, { startReview });
      if (!choices) return Promise.resolve(invalid());
      presented = true;
      const forModel = {
        ok: true,
        presented: true,
        ...(choices.question ? { question: choices.question } : {}),
        options: choices.options,
      };
      return Promise.resolve({ forModel, metadata: { choices }, endsAnswer: true });
    },
  };
}
