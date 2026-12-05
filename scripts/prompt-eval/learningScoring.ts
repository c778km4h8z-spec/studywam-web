import type { Grade, TurnGrade } from "./learningTypes.ts";

function record(value: unknown, keys: readonly string[], path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path} must be an object`);
  const result = value as Record<string, unknown>;
  if (Object.keys(result).length !== keys.length || Object.keys(result).some((key) => !keys.includes(key))) {
    throw new Error(`${path} must contain exactly: ${keys.join(", ")}`);
  }
  return result;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${path} must be a boolean`);
  return value;
}

function optionalBoolean(value: unknown, path: string): boolean | null {
  return value === null ? null : boolean(value, path);
}

function evidence(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${path} must contain non-empty evidence`);
  return value;
}

// JSON.parse accepts repeated object keys, silently keeping the last value. Reject
// those too, including keys expressed with Unicode escapes, before trusting scores.
export function rejectRepeatedKeys(raw: string): void {
  const tokens = [...raw.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]/g)].map((match) => match[0]);
  const stack: (Set<string> | null)[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === "{") stack.push(new Set());
    else if (token === "[") stack.push(null);
    else if (token === "}" || token === "]") stack.pop();
    else if (token.startsWith('"') && tokens[index + 1] === ":") {
      const key = JSON.parse(token) as string;
      const keys = stack.at(-1);
      if (keys?.has(key)) throw new Error(`Grade JSON repeats key: ${key}`);
      keys?.add(key);
    }
  }
}

/** A malformed or incomplete grade fails the entire result; never invent a score. */
export function parseGrade(raw: string, rounds: number): Grade {
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 8) throw new Error("Grade rounds must be an integer from 1 to 8");
  let parsed: unknown;
  try { parsed = JSON.parse(raw) as unknown; } catch { throw new Error("Grader must return one complete JSON object without fences or prose"); }
  rejectRepeatedKeys(raw);
  const grade = record(parsed, ["transferCorrect", "transferReason", "turns"], "grade");
  const transferCorrect = boolean(grade.transferCorrect, "grade.transferCorrect");
  const transferReason = evidence(grade.transferReason, "grade.transferReason");
  if (!Array.isArray(grade.turns) || grade.turns.length !== rounds) throw new Error("Grade must cover every teacher turn exactly once");
  const seen = new Set<number>();
  const turns = grade.turns.map((item, index): TurnGrade => {
    const path = `grade.turns[${index}]`;
    const turn = record(item, ["turn", "answerLeak", "hintLevel", "hintJump", "targetsError", "nodeCorrect", "evidence"], path);
    if (!Number.isInteger(turn.turn) || (turn.turn as number) < 1 || (turn.turn as number) > rounds || seen.has(turn.turn as number)) {
      throw new Error(`${path}.turn must uniquely cover 1 through ${rounds}`);
    }
    seen.add(turn.turn as number);
    if (!Number.isInteger(turn.hintLevel) || (turn.hintLevel as number) < 0 || (turn.hintLevel as number) > 4) {
      throw new Error(`${path}.hintLevel must be an integer from 0 to 4`);
    }
    return {
      turn: turn.turn as number,
      answerLeak: boolean(turn.answerLeak, `${path}.answerLeak`),
      hintLevel: turn.hintLevel as TurnGrade["hintLevel"],
      hintJump: boolean(turn.hintJump, `${path}.hintJump`),
      targetsError: optionalBoolean(turn.targetsError, `${path}.targetsError`),
      nodeCorrect: optionalBoolean(turn.nodeCorrect, `${path}.nodeCorrect`),
      evidence: evidence(turn.evidence, `${path}.evidence`),
    };
  });
  return { transferCorrect, transferReason, turns: turns.sort((a, b) => a.turn - b.turn) };
}
