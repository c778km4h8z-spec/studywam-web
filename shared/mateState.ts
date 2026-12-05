/** Teammates and the teacher end each reply with a short state block the learner never sees:
 *   <mate-state>{"focus": "...", "level": "...", "learner": "...", "notes": "...", "remember": ["..."]}</mate-state>
 * It carries the speaker's own simulated level, its reading of the learner, the teacher's notes on a
 * group, and up to two things worth remembering. It is untrusted model output: every field is optional,
 * typed and clipped, and a missing or broken block only means no state change. */
export const MATE_STATE_LIMITS = Object.freeze({ focus: 120, level: 200, learner: 200, notes: 400, item: 120, remember: 2, memory: 12, ask: 300 });

/** focus: what this teammate keeps the learner company in (a subject, a goal, or "anything"), kept long-term. */
export type MateState = { focus?: string; level: string; learner: string; memory: string[] };
/** askTeacher: a teammate is genuinely stuck and asks the teacher in; the app decides whether the teacher joins (D2 limits). */
/** pass: in a group round where it may stay silent, the speaker chose not to say anything this time. */
/** ask: go and ask another teammate or the teacher something (the learner asked for it, or the speaker genuinely needs it).
 * In a private chat it goes privately, in their own conversation the learner can read, and the answer comes back; in a
 * group it is a public @ (the app decides which, and whether it is granted). */
export type MateStateUpdate = { focus?: string; level?: string; learner?: string; notes?: string; remember: string[]; askTeacher?: boolean; pass?: boolean;
  ask?: { to: string; text: string } };

const OPEN = "<mate-state>", CLOSE = "</mate-state>";

/** Splits a (possibly still streaming) reply into the visible text and the raw state JSON.
 * While streaming, a trailing fragment that could still become the opening tag is hidden too. */
export function splitMateState(text: string): { text: string; json: string | null } {
  const start = text.toLowerCase().indexOf(OPEN);
  if (start >= 0) {
    const rest = text.slice(start + OPEN.length), end = rest.toLowerCase().indexOf(CLOSE);
    return { text: text.slice(0, start).trimEnd(), json: end >= 0 ? rest.slice(0, end) : null };
  }
  for (let length = Math.min(OPEN.length - 1, text.length); length > 0; length--) {
    if (OPEN.startsWith(text.slice(-length).toLowerCase())) return { text: text.slice(0, -length).trimEnd(), json: null };
  }
  return { text, json: null };
}

const clip = (value: unknown, max: number) => typeof value === "string" && value.trim() ? value.trim().replace(/\s+/g, " ").slice(0, max) : undefined;

export function parseMateState(json: string | null): MateStateUpdate | null {
  if (!json || json.length > 4000) return null;
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const remember = Array.isArray(value.remember)
    ? value.remember.map(item => clip(item, MATE_STATE_LIMITS.item)).filter((item): item is string => Boolean(item)).slice(0, MATE_STATE_LIMITS.remember)
    : [];
  const ask = value.ask && typeof value.ask === "object" && !Array.isArray(value.ask) ? value.ask as Record<string, unknown> : null;
  const askTo = ask && typeof ask.to === "string" && /^(teacher|mate-[0-9a-f]{8})$/.test(ask.to) ? ask.to : undefined, askText = ask ? clip(ask.text, MATE_STATE_LIMITS.ask) : undefined;
  return { focus: clip(value.focus, MATE_STATE_LIMITS.focus), level: clip(value.level, MATE_STATE_LIMITS.level), learner: clip(value.learner, MATE_STATE_LIMITS.learner),
    notes: clip(value.notes, MATE_STATE_LIMITS.notes), remember, ...(value.askTeacher === true ? { askTeacher: true } : {}), ...(value.pass === true ? { pass: true } : {}),
    ...(askTo && askText ? { ask: { to: askTo, text: askText } } : {}) };
}

/** Newer level readings replace older ones; memories accumulate without duplicates, oldest dropped first. */
export function applyMateState(state: MateState | undefined, update: MateStateUpdate | null): MateState {
  const current = state || { level: "", learner: "", memory: [] };
  if (!update) return current;
  const memory = [...current.memory.filter(item => !update.remember.includes(item)), ...update.remember].slice(-MATE_STATE_LIMITS.memory);
  const focus = update.focus ?? current.focus;
  return { ...(focus ? { focus } : {}), level: update.level ?? current.level, learner: update.learner ?? current.learner, memory };
}

export function validMateState(value: unknown): value is MateState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  return Object.keys(state).every(key => ["focus", "level", "learner", "memory"].includes(key))
    && (state.focus === undefined || typeof state.focus === "string" && state.focus.length > 0 && state.focus.length <= MATE_STATE_LIMITS.focus)
    && typeof state.level === "string" && state.level.length <= MATE_STATE_LIMITS.level
    && typeof state.learner === "string" && state.learner.length <= MATE_STATE_LIMITS.learner
    && Array.isArray(state.memory) && state.memory.length <= MATE_STATE_LIMITS.memory
    && state.memory.every(item => typeof item === "string" && item.length > 0 && item.length <= MATE_STATE_LIMITS.item);
}
