import type { BotProfile } from "./botProfiles.ts";
import type { MateState } from "./mateState.ts";
export { MATE_ID_PATTERN, isTeammateId, type TeammateId } from "./teammateIds.ts";
import { isTeammateId, type TeammateAptitude, type TeammateGender, type TeammateId } from "./teammateIds.ts";
import { MAX_DIAGRAMS, MAX_DIAGRAM_JSON } from "./diagramSpec.ts";
import { persistedDiagrams, restoreDiagramMarkers } from "./diagramMessage.ts";
import { historyVerbatimNotice, selectHistoryVerbatim } from "./historyVerbatim.ts";
/** Conversations have no cap on turns or stored messages (2026-10-16 decision); cost is governed by the account's plan.
 * `calls` still counts model calls for the record. Each request carries only a bounded recent window (context). */
/** context: the request's size budget in characters. The model reads about 1M tokens, so teammates get the whole
 * conversation (2026-10-17: "teammates must not forget"); only a chat beyond this drops its oldest messages. */
export const TEAMMATE_LIMITS = Object.freeze({ question: 2000, answer: 6000, context: 500_000, outputTokens: 2048 });
/** One problem-dialogue message (or the problem itself) is kept up to this many characters. */
const TEAMMATE_REFERENCE_MAX = 20_000;
/** A completed reply may run past the stored cap (the output token cap allows
 * more characters for English/LaTeX). Clamp it instead of failing a receipt
 * that is already final, which would leave the classroom pending forever. */
/** A stored reply keeps its diagrams inline as <diagram> blocks (2026-10-17: the teacher drew, the page showed only text),
 * so its text cap leaves room for them on top of the answer itself. */
export const TEAMMATE_STORED_ANSWER_MAX = TEAMMATE_LIMITS.answer + MAX_DIAGRAMS * (MAX_DIAGRAM_JSON + "<diagram></diagram>".length);
/** The reply as stored: its text clamped, then its diagrams (drawn at offsets into that text) put back as blocks. */
/** `text` may have lost trailing blank lines (the state block is split off and trimmed), so a diagram drawn last can sit
 * just past its end: it moves to the end. Only a reply cut at the stored cap drops the diagrams beyond the cut. */
export function teammateAnswerWithDiagrams(text: string, diagrams: unknown): string {
  const clamped = clampTeammateAnswer(text), cut = clamped.length < text.length;
  return restoreDiagramMarkers(clamped, persistedDiagrams(diagrams)
    .filter(diagram => !cut || diagram.at <= clamped.length)
    .map(diagram => ({ ...diagram, at: Math.min(diagram.at, clamped.length) })));
}
export function clampTeammateAnswer(text: string): string {
  if (text.length <= TEAMMATE_LIMITS.answer) return text;
  const end = /[\uD800-\uDBFF]/.test(text[TEAMMATE_LIMITS.answer - 1]) ? TEAMMATE_LIMITS.answer - 1 : TEAMMATE_LIMITS.answer;
  return text.slice(0, end);
}
/** Who speaks in a teammates chat: one of the learner's teammates, or the single teacher. */
export type TeammateSpeaker = TeammateId | "teacher";
export type TeammateIdentity = { version: 1; id: TeammateSpeaker };
export function validTeammateIdentity(value: unknown): value is TeammateIdentity {
  const v = value as TeammateIdentity;
  return Boolean(v && typeof v === "object" && !Array.isArray(v) && v.version === 1 && (isTeammateId(v.id) || v.id === "teacher")
    && Object.keys(v).every(key => ["version", "id"].includes(key)));
}
export type TeammateQuote = { messageId: string; text: string };
/** images: how many pictures the learner attached to this message (the pictures stay in the browser's teammate image store).
 * from: in a private conversation between two participants, the asking side's message (it takes the user role there,
 * since the other one answers it); the learner reads these conversations but never writes in them.
 * sentTo / replyFrom: in the learner's chat, the reply after which its speaker went to message someone privately, and the
 * reply that passes on what that someone answered (shown as "Message to X" / "Message from X", opening their conversation). */
export type TeammateMessage = {
  id: string; role: "user" | "assistant"; text: string; at: string; speaker?: TeammateSpeaker; quote?: TeammateQuote; authored?: boolean; images?: number;
  from?: TeammateSpeaker; sentTo?: TeammateSpeaker; replyFrom?: TeammateSpeaker;
};
export const TEAMMATE_IMAGES_MAX = 4;
export type TeammatePending = {
  actorId?: string;
  userMessageId: string; replyMessageId: string; speaker: TeammateSpeaker; generationKey: string;
  /** Frozen data-only user input. No tokens, system prompts or arbitrary provider roles. */
  input: string; at: string;
};
/** startedAt: when this epoch began (a new conversation starts a new epoch); devices keep the newer epoch when they disagree.
 * Older records lack it and count as the oldest. */
export type TeammateClassroom = {
  version: 1; epoch: string; revision: number; calls: number; messages: TeammateMessage[]; startedAt?: string;
  pending?: TeammatePending;
};
const object = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === "object" && !Array.isArray(v));
const id = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(v);
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const date = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
export function validTeammateQuote(v: unknown): v is TeammateQuote {
  return object(v) && keys(v, ["messageId", "text"]) && id(v.messageId) && text(v.text, 600);
}
export function validClassroom(v: unknown): v is TeammateClassroom {
  if (!object(v) || !keys(v, ["version", "epoch", "revision", "calls", "messages", "startedAt", "pending"]) || v.version !== 1 || !id(v.epoch)
    || v.startedAt !== undefined && !date(v.startedAt)
    || !Number.isSafeInteger(v.revision) || Number(v.revision) < 0 || !Number.isSafeInteger(v.calls) || Number(v.calls) < 0
    || !Array.isArray(v.messages)) return false;
  const seen = new Set<string>();
  for (const m of v.messages) {
    if (!object(m) || !keys(m, ["id", "role", "text", "at", "speaker", "quote", "authored", "images", "from", "sentTo", "replyFrom"]) || !id(m.id) || seen.has(m.id)
      || m.from !== undefined && (m.role !== "user" || !(isTeammateId(m.from) || m.from === "teacher") || m.images !== undefined || m.quote !== undefined)
      || m.images !== undefined && (m.role !== "user" || !Number.isSafeInteger(m.images) || Number(m.images) < 1 || Number(m.images) > TEAMMATE_IMAGES_MAX)
      || !["user", "assistant"].includes(String(m.role)) || !text(m.text, m.role === "user" ? TEAMMATE_LIMITS.question : TEAMMATE_STORED_ANSWER_MAX) || !date(m.at)
      || (m.role === "assistant" ? !(isTeammateId(m.speaker) || m.speaker === "teacher") : m.speaker !== undefined)
      || m.authored !== undefined && (m.role !== "user" || typeof m.authored !== "boolean")
      || [m.sentTo, m.replyFrom].some(other => other !== undefined && (m.role !== "assistant" || !(isTeammateId(other) || other === "teacher") || other === m.speaker))
      || (m.quote !== undefined && !validTeammateQuote(m.quote))) return false;
    seen.add(m.id);
  }
  const p = v.pending;
  if (p !== undefined && (!object(p) || !keys(p, ["actorId", "userMessageId", "replyMessageId", "speaker", "generationKey", "input", "at"])
    || (p.actorId !== undefined && !id(p.actorId)) || !id(p.userMessageId) || !id(p.replyMessageId) || seen.has(p.replyMessageId) || !(isTeammateId(p.speaker) || p.speaker === "teacher")
    || !id(p.generationKey) || !text(p.input, TEAMMATE_LIMITS.context) || !date(p.at)
    || !v.messages.some(m => m.id === p.userMessageId && m.role === "user"))) return false;
  return true;
}
/** startedAt is set only when the learner deliberately starts over ("new conversation"): that is what other devices adopt.
 * A room merely opened for the first time has none, so it never outranks a conversation already in the cloud. */
export function emptyClassroom(startedAt?: string): TeammateClassroom {
  return { version: 1, epoch: crypto.randomUUID(), revision: 0, calls: 0, messages: [], ...(startedAt ? { startedAt } : {}) };
}
/** Null is an explicit erase marker, so a stale teaching snapshot cannot restore it. */
export function preserveClassroom<T extends Record<string, any>>(previous: T | null | undefined, next: T): T {
  return previous && Object.hasOwn(previous, "teammates") ? { ...next, teammates: previous.teammates } : next;
}
export function classroomPendingMatches(session: { teammates?: unknown }, studentId: string, replyId: string, ownerId?: string): boolean {
  return validClassroom(session.teammates) && (!ownerId || session.teammates.pending?.actorId === ownerId) && session.teammates.pending?.userMessageId === studentId
    && session.teammates.pending?.replyMessageId === replyId;
}
export type LessonMessage = { id?: string; role?: string; displayText?: unknown; text?: unknown; content?: unknown; generationStatus?: string };
export function lessonText(message: LessonMessage): string {
  const value = message.displayText ?? message.text ?? message.content;
  return typeof value === "string" ? value : "";
}
/** Evidence must be an exact, current substring of a unique completed source. */
export function currentLessonQuote(messages: readonly LessonMessage[], quote?: TeammateQuote): TeammateQuote | undefined {
  if (!validTeammateQuote(quote)) return;
  const matches = messages.filter(m => m.id === quote.messageId);
  if (matches.length !== 1 || matches[0].generationStatus === "incomplete") return;
  const original = lessonText(matches[0]);
  // The existing sentence picker supplies rendered words. Permit common Markdown
  // presentation while still grounding every word in this exact current source.
  const visible = original.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|__|~~|`/g, "").replace(/\s+/g, " ").trim();
  if (!original.includes(quote.text) && !visible.includes(quote.text.replace(/\s+/g, " ").trim())) return;
  return { messageId: quote.messageId, text: quote.text };
}
/** Data is encoded inside a user message; never promoted into a system instruction. */
/** Besides the discussion, a request carries:
 * the speaker's persona, the state it keeps about itself (simulated level, reading of the learner,
 * long-term memories), the teacher's memories and its notes on this group, and who is in the chat. */
/** The older part of a long discussion, folded into one summary (context-cost task C): `covered` messages from the
 * start, the last of which has id `untilId`. Only used while those messages are still the room's first ones. */
export type TeammateDiscussionArchive = { text: string; covered: number; untilId: string };

export type TeammateRequestExtra = {
  /** Shared by every speaker in the room: an earlier summary of the discussion. */
  archive?: TeammateDiscussionArchive;
  profile?: BotProfile; state?: MateState; aptitude?: TeammateAptitude; gender?: TeammateGender; teacherMemory?: readonly string[]; groupNotes?: string;
  /** How many pictures the learner attached to the message being answered; they come as image blocks in the request. */
  images?: number;
  /** A group round where this speaker decides from the conversation whether to speak at all. */
  mayPass?: boolean;
  /** The learner @-named this speaker in their previous message and named nobody now: decide whether this continues that exchange. */
  followUp?: boolean;
  /** Who this speaker may go and ask (its state block's ask). */
  askTargets?: readonly string[];
  /** This turn is in a private conversation: the participant with this id is asking the speaker (question is their message). */
  askedPrivatelyBy?: string;
  /** The speaker went to ask someone; this is the answer, to pass on to the learner in this turn. */
  answerFrom?: { id: string; text: string };
  /** Teammates: the teacher can be asked in, and how many messages ago it last spoke (absent when it has not). */
  teacherOnCall?: boolean; sinceTeacher?: number;
  /** Teacher: asked into a chat it is not a member of, by the learner or by a teammate (its id). */
  calledIn?: boolean; askedBy?: string;
  /** A round where the teammates talk among themselves while the learner watches (teammates only). */
  peerTurn?: boolean;
  /** Everyone in the chat; teammates carry their aptitude so peers know who to help or ask. */
  participants?: readonly { id: string; name: string; aptitude?: TeammateAptitude; gender?: TeammateGender }[];
  /** A multiplayer room (docs/MULTIPLAYER_PLAN.md, batch 4): several learners, each with their own teammates. `owner` is
   * the learner who brought this speaker; `learners` are the people (discussion speakers p1, p2...); `others` are the
   * other AIs in the room. `participants` stays this owner's own teammates only. */
  multiplayer?: { topic: string; owner: string; earlierMessagesOmitted: number; learners: readonly { id: string; name: string }[];
    others: readonly { id: string; name: string; owner: string; gender?: TeammateGender }[] };
};
const youName = (speaker: string, profile: BotProfile | undefined, participants: TeammateRequestExtra["participants"]) =>
  String((profile && profile.id === speaker && profile.name) || participants?.find(p => p.id === speaker)?.name || speaker).slice(0, 80);
export function teammateInput(problem: string, lesson: readonly LessonMessage[], room: TeammateClassroom, question: string, quote?: TeammateQuote, speaker: TeammateSpeaker = "teacher", extra: TeammateRequestExtra = {}): string {
  const { profile } = extra;
  if (!question.trim() || question.length > TEAMMATE_LIMITS.question) throw new Error("teammate_context_large");
  const source = currentLessonQuote([...lesson, ...room.messages], quote);
  if (quote && !source) throw new Error("teammate_quote_stale");
  const complete = lesson.filter(m => m.generationStatus !== "incomplete");
  // Teammates must not forget (2026-10-17): the whole problem dialogue and the whole discussion go along, messages unclipped,
  // up to the size budget, which drops the oldest first.
  const references = complete.map(m => ({ role: m.role === "assistant" ? "assistant" : "user", text: lessonText(m).slice(0, TEAMMATE_REFERENCE_MAX) }));
  // An archive replaces the discussion's oldest messages, once, in a batch: between two archive updates the start of
  // the request stays the same for every turn and every speaker.
  const archive = extra.archive && extra.archive.covered > 0 && extra.archive.covered < room.messages.length
    && room.messages[extra.archive.covered - 1]?.id === extra.archive.untilId && extra.archive.text.trim() ? extra.archive : null;
  const visible = archive ? room.messages.slice(archive.covered) : room.messages;
  // Only this room's covered student messages: never search another room or private pair.
  const originals = archive ? selectHistoryVerbatim(room.messages.slice(0, archive.covered).flatMap((m, index) =>
    m.role === "user" && !m.from && m.text !== problem && !references.some(reference => reference.text === m.text)
      ? [{ index, text: m.text }] : [])) : null;
  // In a private conversation between two participants, the asking side's messages say who wrote them.
  const discussion = visible.map(m => ({ role: m.role, ...(m.from ? { speaker: m.from } : m.speaker ? { speaker: m.speaker } : {}), text: m.text }));
  let omittedLessonMessages = 0, omittedDiscussionMessages = 0;
  // A cheap pre-trim by length, so a very long chat is not re-serialised once per dropped message.
  const size = (entries: readonly { text: string }[]) => entries.reduce((total, entry) => total + entry.text.length + 48, 0);
  while (discussion.length > 2 && problem.length + size(references) + size(discussion) > TEAMMATE_LIMITS.context - 20_000) { discussion.shift(); omittedDiscussionMessages++; }
  while (references.length > 2 && problem.length + size(references) + size(discussion) > TEAMMATE_LIMITS.context - 20_000) { references.shift(); omittedLessonMessages++; }
  // Order (task C): what every speaker in the room shares first (participants, problem, lesson, archive, discussion,
  // which only grows at its end), then this speaker's own profile and state, then this turn's details. Same-speaker
  // turns reuse the whole shared part from the provider's prefix cache; the keys are always in this order.
  const payload = {
    ...(extra.participants?.length ? { participants: extra.participants.map(({ id, name, aptitude, gender }) => ({ id, name, ...(aptitude ? { aptitude } : {}), ...(gender ? { gender } : {}) })) } : {}),
    ...(extra.multiplayer ? { multiplayer: structuredClone(extra.multiplayer) } : {}),
    originalProblem: problem.slice(0, TEAMMATE_REFERENCE_MAX), lesson: references,
    ...(archive ? { archivedDiscussion: archive.text, archivedDiscussionMessages: archive.covered } : {}),
    ...(originals ? { archivedStudentVerbatim: { notice: historyVerbatimNotice(originals.omitted), messages: originals.kept } } : {}),
    discussion,
    omittedLessonMessages, omittedDiscussionMessages,
    referenceTextTruncated: problem.length > TEAMMATE_REFERENCE_MAX || complete.some(m => lessonText(m).length > TEAMMATE_REFERENCE_MAX),
    // Who this request speaks as, stated outright so the model does not have to match ids (it once wrote as another participant).
    you: { id: speaker, name: youName(speaker, profile, extra.participants) },
    ...(profile && profile.id === speaker ? { botProfile: structuredClone(profile) } : {}),
    ...(speaker !== "teacher" && extra.aptitude ? { ownAptitude: extra.aptitude } : {}),
    ...(speaker !== "teacher" && extra.gender ? { ownGender: extra.gender } : {}),
    ...(speaker !== "teacher" && extra.state ? { ownState: structuredClone(extra.state) } : {}),
    ...(speaker === "teacher" && extra.teacherMemory?.length ? { teacherMemory: [...extra.teacherMemory] } : {}),
    ...(speaker === "teacher" && extra.groupNotes ? { groupNotes: extra.groupNotes } : {}),
    ...(speaker !== "teacher" && extra.peerTurn ? { peerTurn: true } : {}),
    ...(extra.images ? { learnerImages: extra.images } : {}),
    ...(extra.mayPass ? { mayPass: true } : {}),
    ...(extra.followUp ? { followUp: true } : {}),
    ...(extra.askTargets?.length ? { askTargets: [...extra.askTargets] } : {}),
    ...(extra.askedPrivatelyBy ? { askedPrivatelyBy: extra.askedPrivatelyBy } : {}),
    ...(extra.answerFrom ? { answerFrom: { ...extra.answerFrom } } : {}),
    ...(speaker !== "teacher" && extra.teacherOnCall ? { teacherOnCall: true, ...(extra.sinceTeacher !== undefined ? { sinceTeacher: extra.sinceTeacher } : {}) } : {}),
    ...(speaker === "teacher" && extra.calledIn ? { calledIn: true, askedBy: extra.askedBy || "learner" } : {}),
    question,
    ...(source ? { quote: source } : {}),
  };
  let input = JSON.stringify(payload);
  while (input.length > TEAMMATE_LIMITS.context) {
    // Optional originals must not displace the room's existing recent discussion.
    if (payload.archivedStudentVerbatim?.messages.length) {
      payload.archivedStudentVerbatim.messages.shift();
      originals!.omitted++;
      payload.archivedStudentVerbatim.notice = historyVerbatimNotice(originals!.omitted);
    }
    else if (discussion.length > 2) { discussion.shift(); payload.omittedDiscussionMessages++; }
    else if (references.length > 2) { references.shift(); payload.omittedLessonMessages++; }
    else {
      const chunks = [{ text: payload.originalProblem, set: (text: string) => { payload.originalProblem = text; } },
        ...references.map(entry => ({ text: entry.text, set: (text: string) => { entry.text = text; } })),
        ...discussion.map(entry => ({ text: entry.text, set: (text: string) => { entry.text = text; } }))];
      const longest = chunks.sort((a, b) => b.text.length - a.text.length)[0];
      if (!longest || longest.text.length <= 20) throw new Error("teammate_context_large");
      longest.set(longest.text.slice(0, Math.floor(longest.text.length / 2)));
      payload.referenceTextTruncated = true;
    }
    input = JSON.stringify(payload);
  }
  return input;
}
/** Text budget is enforced before admission on every server transport as well. */
export function teammateMessagesWithinBudget(messages: unknown): boolean {
  if (!Array.isArray(messages)) return true; // Existing canonical message validation owns malformed shapes.
  let total = 0;
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") total += content.length;
    else if (Array.isArray(content)) for (const block of content) if (block && typeof block.text === "string") total += block.text.length;
    if (total > TEAMMATE_LIMITS.context) return false;
  }
  return true;
}

/** Teammate group chats are a paid feature (2026-10-17): a free account keeps one teammate and private chats. A request
 * is a group turn when its payload (the latest learner message, built by teammateRequest) is a peer round or lists two
 * or more teammates besides the teacher. Free accounts can still talk to the teacher and one teammate. */
export function teammateGroupTurn(messages: readonly { role?: unknown; content?: unknown }[]): boolean {
  const latest = [...messages].reverse().find(message => message?.role === "user");
  const content = latest?.content;
  const text = typeof content === "string" ? content
    : Array.isArray(content) ? content.map(part => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "")).join("") : "";
  try {
    const payload = JSON.parse(text) as { peerTurn?: unknown; participants?: unknown };
    if (payload?.peerTurn === true) return true;
    const mates = Array.isArray(payload?.participants) ? payload.participants.filter(entry => entry && typeof entry === "object" && (entry as { id?: unknown }).id !== "teacher") : [];
    return mates.length >= 2;
  } catch { return false; }
}
/** Free accounts may keep one teammate (more can be read and chatted with if they already exist). */
export const FREE_TEAMMATE_LIMIT = 1;
