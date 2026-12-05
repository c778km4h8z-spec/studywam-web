import { createReviewController, type ReviewControllerSnapshot } from "../review/reviewController.ts";
import { reviewItemKey, type ReviewItemView } from "../review/reviewQueue.ts";
import { reviewCopy } from "../copy/review.ts";
import { reviewChatCopy } from "../copy/reviewChat.ts";
import type { ReviewGrade, ReviewItem } from "../../shared/reviewChat.ts";
import {
  asReviewGrade,
  itemPageMessage,
  learnerLineMessage,
  pausePageMessage,
  reviewItemForRequest,
  reviewMarkOf,
  summaryPageMessage,
  withReviewGrade,
  type ReviewChatContent,
  type ReviewChatMessage,
  type ReviewChatResult,
} from "./reviewChatModel.ts";
import { withTeacherChoiceChosen, type TeacherChoicePick } from "../teacherTools/storedChoices.ts";

/**
 * One review round inside the teacher conversation (F19 R2), without React. The queue, its order and the scoring are the existing
 * review controller (src/review/reviewController.ts) and the existing save functions; this only decides which message goes into the
 * conversation next. A rating is saved first; only when it is saved does the next item appear (a failed save leaves the item and an
 * error with a retry, and the controller never counts it twice).
 */

/** Only identifiers and small text are checkpointed; item pictures are read again on retry. */
export type PendingReviewWrite = {
  kind: "start" | "advance" | "stop";
  messageId: string;
  itemKey?: string;
  grade?: { messageId: string; quality: ReviewGrade };
  lead?: { id: string; text: string };
  choice?: TeacherChoicePick;
  fresh?: boolean;
};

function pendingWriteFrom(value: unknown): PendingReviewWrite | undefined {
  if (!value || typeof value !== "object") return undefined;
  const entry = value as Record<string, any>;
  const id = (candidate: unknown): candidate is string => typeof candidate === "string" && candidate.length > 0 && candidate.length <= 512;
  if (!["start", "advance", "stop"].includes(entry.kind) || !id(entry.messageId)
    || entry.itemKey !== undefined && (!id(entry.itemKey) || !/^(card|wrong):.+/.test(entry.itemKey))
    || entry.fresh !== undefined && typeof entry.fresh !== "boolean") return undefined;
  if (entry.grade !== undefined && (entry.kind !== "advance" || !entry.grade || !id(entry.grade.messageId) || ![0, 3, 5].includes(entry.grade.quality))) return undefined;
  if (entry.kind === "advance" && !entry.grade) return undefined;
  if (entry.lead !== undefined && (!entry.lead || !id(entry.lead.id) || typeof entry.lead.text !== "string")) return undefined;
  if (entry.choice !== undefined && (!entry.choice || !id(entry.choice.messageId) || !Number.isSafeInteger(entry.choice.index) || entry.choice.index < 0)) return undefined;
  return { kind: entry.kind, messageId: entry.messageId,
    ...(entry.itemKey ? { itemKey: entry.itemKey } : {}),
    ...(entry.grade ? { grade: { messageId: entry.grade.messageId, quality: entry.grade.quality } } : {}),
    ...(entry.lead ? { lead: { id: entry.lead.id, text: entry.lead.text } } : {}),
    ...(entry.choice ? { choice: { messageId: entry.choice.messageId, index: entry.choice.index } } : {}),
    ...(entry.fresh !== undefined ? { fresh: entry.fresh } : {}) };
}

/** Saved on this device so a stopped round carries on from what is left, and a reload keeps the round. */
export type ReviewChatCheckpoint = {
  version: 1;
  ownerId: string;
  /** The conversation the round is in, and the message of the item on screen. */
  sessionId: string;
  currentMessageId: string;
  running: boolean;
  queue: ReviewControllerSnapshot;
  results: ReviewChatResult[];
  pending?: PendingReviewWrite;
};

export type ReviewChatStore = {
  read: (ownerId: string) => ReviewChatCheckpoint | null;
  write: (checkpoint: ReviewChatCheckpoint) => void;
  clear: (ownerId: string) => void;
};

export type ApplyPageMessages = (
  update: (messages: any[]) => any[],
  options?: { createSession?: { title: string; fresh?: boolean } },
) => Promise<boolean>;

export type ReviewChatDeps = {
  ownerId: () => string;
  /** Every saved item (to reconcile a saved round) and today's due items the learner can review. */
  items: () => { available: readonly ReviewItemView[]; due: readonly ReviewItemView[] };
  /** The card / entry behind an item, or null when it is gone. */
  content: (item: ReviewItemView) => Promise<ReviewChatContent | null> | ReviewChatContent | null;
  /** The existing save: card review or wrong-book review (SM-2 unchanged). */
  persistGrade: (item: ReviewItemView, quality: number) => Promise<boolean> | boolean;
  canExecute: (item: ReviewItemView) => boolean;
  /** The conversation now on the teacher page and its id ("" before one exists). */
  sessionId: () => string;
  /** Puts page messages into the conversation and saves it; false when it cannot right now (a reply is being written). */
  apply: ApplyPageMessages;
  makeId: () => string;
  store: ReviewChatStore;
  title: () => string;
  onChange?: () => void;
};

export type ReviewChatView = {
  /** A round is running in the conversation on screen. */
  active: boolean;
  /** A stopped round has items left (the next start carries on). */
  paused: boolean;
  position: number;
  total: number;
  currentMessageId: string;
  busy: boolean;
  error: string;
  /** Today's due count the teacher is told about when no round is running. */
  dueCount: number;
};

const sameSnapshot = (snapshot: ReviewControllerSnapshot) => ({ ...snapshot, queue: snapshot.queue.slice(), scoredKeys: snapshot.scoredKeys.slice() });

export function createReviewChatSession(deps: ReviewChatDeps) {
  const controller = createReviewController();
  let ownerId = "";
  let sessionId = "";
  let currentMessageId = "";
  let currentItemKey = "";
  let currentContent: ReviewChatContent | null = null;
  let running = false;
  let busy = false;
  let error = "";
  let lastGrade: { messageId: string; quality: ReviewGrade } | null = null;
  let results: ReviewChatResult[] = [];
  let pending: PendingReviewWrite | undefined;
  const contentCache = new Map<string, ReviewChatContent>();
  let generation = 0;
  type Operation = { generation: number; ownerId: string; sessionId: string };
  const operation = (): Operation => ({ generation: ++generation, ownerId: deps.ownerId(), sessionId: deps.sessionId() });
  const owns = (op: Operation) => op.generation === generation && op.ownerId === ownerId && deps.ownerId() === op.ownerId;
  const here = (op: Operation) => owns(op) && deps.sessionId() === op.sessionId;

  const changed = () => deps.onChange?.();
  const snapshot = () => controller.getSnapshot();
  const save = () => {
    const owner = ownerId || deps.ownerId();
    if (!owner) return;
    const state = snapshot();
    if (!pending && (state.phase === "idle" || state.phase === "complete")) { deps.store.clear(owner); return; }
    deps.store.write({ version: 1, ownerId: owner, sessionId, currentMessageId, running, queue: sameSnapshot(state), results: results.slice(), ...(pending ? { pending: { ...pending } } : {}) });
  };

  /** Reads the saved round for this owner (call once per owner, after the study data is loaded). */
  const load = () => {
    generation += 1;
    ownerId = deps.ownerId();
    running = false; busy = false; sessionId = ""; currentMessageId = ""; currentItemKey = ""; currentContent = null; results = []; error = ""; lastGrade = null; pending = undefined;
    contentCache.clear();
    controller.reset();
    const saved = ownerId ? deps.store.read(ownerId) : null;
    if (saved && saved.version === 1 && saved.ownerId === ownerId) {
      const savedPending = pendingWriteFrom(saved.pending);
      controller.setAvailableItems(deps.items().available);
      if (controller.restore(saved.queue) && (controller.getSnapshot().phase === "paused" || savedPending && controller.getSnapshot().phase === "complete")) {
        sessionId = typeof saved.sessionId === "string" ? saved.sessionId : "";
        currentMessageId = typeof saved.currentMessageId === "string" ? saved.currentMessageId : "";
        results = Array.isArray(saved.results) ? saved.results.filter(result => result && (result.kind === "card" || result.kind === "wrong") && typeof result.id === "string") : [];
        pending = savedPending;
        if (pending?.itemKey && pending.itemKey !== (snapshot().currentItem ? reviewItemKey(snapshot().currentItem!) : undefined)) {
          pending = { ...pending, messageId: deps.makeId(), itemKey: snapshot().currentItem ? reviewItemKey(snapshot().currentItem!) : undefined };
        }
        if (pending) error = reviewChatCopy.messageSaveFailed;
        // A round that was running when the page closed is still running in its own conversation; it shows again when that conversation is open.
        const original = saved.queue.queue[saved.queue.currentIndex];
        const restored = snapshot().currentItem;
        if (!pending && saved.running === true && sessionId && currentMessageId && original && restored
          && reviewItemKey(original) === reviewItemKey(restored)) { controller.resume(); running = true; }
        else currentMessageId = "";
        if (pending) save();
      } else {
        controller.reset();
        deps.store.clear(ownerId);
      }
    }
    changed();
  };

  const contentFor = async (item: ReviewItemView, op: Operation) => {
    const key = reviewItemKey(item);
    const cached = contentCache.get(key);
    if (cached) return cached;
    const content = await deps.content(item);
    // Content with a picture that could not be loaded is not kept: the next read (a reload, a restart) tries again.
    if (here(op) && content && !(content.kind === "wrong" && content.missingImages)) contentCache.set(key, content);
    return content;
  };

  /** The current item's message, skipping items whose card or entry no longer exists. Null when the round has nothing left. */
  const nextItemMessage = async (op: Operation, messageId = deps.makeId()): Promise<{ message: ReviewChatMessage; content: ReviewChatContent } | null> => {
    for (;;) {
      if (!here(op)) return null;
      const state = snapshot();
      const item = state.currentItem;
      if (state.phase !== "active" || !item) return null;
      const content = await contentFor(item, op);
      if (!here(op)) return null;
      if (content) {
        return { message: itemPageMessage(item, content, state.currentIndex + 1, state.queue.length, messageId), content };
      }
      controller.remove(item);
    }
  };

  const isHere = () => running && ownerId === deps.ownerId() && Boolean(sessionId) && deps.sessionId() === sessionId;
  const hasCurrentIdentity = () => {
    const item = snapshot().currentItem;
    return Boolean(currentMessageId && item && currentItemKey === reviewItemKey(item));
  };
  const pause = () => {
    controller.pause();
    running = false; currentMessageId = ""; currentItemKey = ""; currentContent = null; lastGrade = null;
    if (pending) error = reviewChatCopy.messageSaveFailed;
    save();
  };
  const interrupted = (op: Operation) => {
    if (here(op)) return false;
    if (owns(op)) pause();
    return true;
  };

  /** Refresh only outside an in-flight operation: the save callback may synchronously publish its own new count. */
  const refresh = () => {
    if (busy || ownerId !== deps.ownerId()) return;
    const before = snapshot();
    const beforeSerialized = JSON.stringify(before);
    const item = before.currentItem;
    const available = deps.items().available;
    const latest = item && available.find(candidate => reviewItemKey(candidate) === reviewItemKey(item));
    const invalid = item && (!latest || latest.status !== "active"
      || typeof item.reviewCount === "number" && typeof latest.reviewCount === "number" && latest.reviewCount > item.reviewCount);
    controller.setAvailableItems(available);
    if (invalid) {
      // Reconcile authoritative completion counts and invalidate the old message together.
      controller.restore(snapshot());
      if (pending?.itemKey) {
        pending = { ...pending, messageId: deps.makeId(), itemKey: snapshot().currentItem ? reviewItemKey(snapshot().currentItem!) : undefined };
      }
      generation += 1;
      pause();
      error = reviewChatCopy.itemChanged;
    }
    if (invalid || JSON.stringify(snapshot()) !== beforeSerialized) { save(); changed(); }
  };

  const mergeMessages = (messages: any[], additions: ReviewChatMessage[]) => {
    const ids = new Set(messages.map(message => message.id));
    return [...messages, ...additions.filter(message => !ids.has(message.id))];
  };

  /** Finish only the conversation write. The rating and advanced cursor are already durable. */
  const flushPending = async (op: Operation): Promise<boolean> => {
    const write = pending;
    if (!write || !here(op) || sessionId && sessionId !== op.sessionId) return false;
    let next: Awaited<ReturnType<typeof nextItemMessage>> = null;
    if (write.kind !== "stop") {
      if (snapshot().phase === "paused") controller.resume();
      try { next = await nextItemMessage(op, write.messageId); }
      catch {
        if (owns(op)) { pause(); error = reviewChatCopy.messageSaveFailed; save(); }
        return false;
      }
      if (interrupted(op)) return false;
    }
    const state = snapshot();
    if (write.kind !== "stop") {
      const itemKey = state.currentItem ? reviewItemKey(state.currentItem) : undefined;
      if (write.itemKey !== itemKey) {
        write.itemKey = itemKey; write.messageId = deps.makeId();
        if (next) { next.message.id = write.messageId; next.message.revision = write.messageId; }
      }
      save();
    }
    const message = write.kind === "stop"
      ? pausePageMessage(results.length, state.queue.length, write.messageId)
      : next?.message ?? summaryPageMessage(results, Math.max(state.queue.length, results.length), write.messageId);
    const lead = write.lead ? [learnerLineMessage(write.lead.text, write.lead.id)] : [];
    let destination = "";
    let applied = false;
    try {
      applied = await deps.apply(messages => {
        if (!owns(op) || write.kind !== "start" && !here(op)) return messages;
        destination = deps.sessionId();
        const existing = messages.find(candidate => candidate.id === message.id);
        if (existing && (existing.role !== message.role || existing.displayText !== message.displayText
          || JSON.stringify(reviewMarkOf(existing)) !== JSON.stringify(message.review))) {
          // A reconciled target must never inherit another item's visible message identity.
          write.messageId = deps.makeId(); message.id = write.messageId; message.revision = write.messageId;
          save();
        }
        const marked = write.grade ? withReviewGrade(messages, write.grade.messageId, write.grade.quality) : messages;
        return mergeMessages(withTeacherChoiceChosen(marked, write.choice), [...lead, message]);
      }, write.kind === "start" ? { createSession: { title: deps.title(), ...(write.fresh ? { fresh: true } : {}) } } : undefined);
    } catch { applied = false; }
    if (!owns(op)) return false;
    if (destination) sessionId = destination;
    if (destination && deps.sessionId() !== destination || !destination && !here(op)) { pause(); return false; }
    if (!applied) {
      controller.pause(); running = false;
      currentMessageId = ""; currentItemKey = ""; currentContent = null;
      error = reviewChatCopy.messageSaveFailed;
      save(); return false;
    }
    pending = undefined; error = "";
    if (write.kind === "stop") pause();
    else if (next) {
      sessionId = deps.sessionId(); running = true;
      currentMessageId = next.message.id; currentItemKey = reviewItemKey(state.currentItem!); currentContent = next.content;
    } else {
      running = false; currentMessageId = ""; currentItemKey = ""; currentContent = null;
      controller.reset(); results = [];
    }
    save(); return true;
  };

  return {
    refresh,
    load,

    view(): ReviewChatView {
      const state = snapshot();
      const here = isHere() && state.phase === "active";
      return {
        active: here,
        paused: !here && (state.phase === "paused" || state.phase === "active") && state.currentIndex < state.queue.length,
        position: Math.min(state.currentIndex + 1, Math.max(1, state.queue.length)),
        total: state.queue.length,
        currentMessageId: here && hasCurrentIdentity() ? currentMessageId : "",
        busy,
        error: ownerId === deps.ownerId() && (!sessionId || deps.sessionId() === sessionId) ? error : "",
        dueCount: deps.items().due.length,
      };
    },

    /**
     * Starts today's review in the conversation on the teacher page (opening one when there is none). A stopped round carries on
     * from what is left. `learnerLine` is the visible learner message when the start came from a teacher option. False when there
     * is nothing to review or the conversation cannot take a message right now.
     * `choice` (F19 R3) is the teacher option that started it: the pick is written onto that teacher message in the same save.
     * `newConversation` (F19 R3): started from outside the teacher page, so it opens its own conversation unless the one on screen
     * is already a review conversation.
     */
    async start(options: { learnerLine?: string; choice?: TeacherChoicePick; newConversation?: boolean } = {}): Promise<boolean> {
      if (busy) return false;
      refresh();
      if (pending) return this.retry();
      if (isHere() && snapshot().phase === "active" && hasCurrentIdentity()) return true;
      const op = operation();
      busy = true; error = ""; changed();
      try {
        const { available, due } = deps.items();
        controller.setAvailableItems(available);
        const state = snapshot();
        const resumable = (state.phase === "paused" || state.phase === "active") && state.currentIndex < state.queue.length;
        if (resumable) controller.resume();
        else {
          if (!due.length) return false;
          results = [];
          controller.start(due);
        }
        const next = await nextItemMessage(op);
        if (interrupted(op)) return false;
        if (!next) { controller.reset(); results = []; save(); return false; }
        sessionId = op.sessionId;
        pending = { kind: "start", messageId: next.message.id, itemKey: reviewItemKey(snapshot().currentItem!),
          ...(options.learnerLine?.trim() ? { lead: { text: options.learnerLine.trim(), id: deps.makeId() } } : {}),
          ...(options.choice ? { choice: options.choice } : {}), ...(options.newConversation ? { fresh: true } : {}) };
        save();
        return await flushPending(op);
      } finally {
        if (owns(op)) { busy = false; refresh(); changed(); }
      }
    },

    /** The learner tapped a rating under the item on screen. Saves it with the existing function, then shows the next item or the summary. */
    async grade(messageId: string, quality: number): Promise<boolean> {
      if (busy || pending) return false;
      refresh();
      const state = snapshot();
      const item = state.currentItem;
      if (busy || !isHere() || !hasCurrentIdentity() || messageId !== currentMessageId || !item) return false;
      const grade = asReviewGrade(item.kind, quality);
      if (grade === null) return false;
      const op = operation();
      busy = true; error = ""; lastGrade = { messageId, quality: grade }; changed();
      try {
        const title = (currentContent?.kind === "card" ? currentContent.front : currentContent?.problem) || item.title;
        const result = await controller.scoreCurrent(grade, deps.persistGrade, deps.canExecute);
        if (!owns(op)) return false;
        if (!result.ok) {
          if (interrupted(op)) return false;
          if (!result.busy) error = result.error || reviewCopy.scoreFailed;
          return false;
        }
        lastGrade = null;
        results = [...results.filter(entry => !(entry.kind === item.kind && entry.id === item.id)), { kind: item.kind, id: item.id, quality: grade, title: firstLine(title) }];
        // Persist the message identity before any slow item/image read, including a complete queue's final summary.
        currentMessageId = ""; currentItemKey = ""; currentContent = null;
        pending = { kind: "advance", messageId: deps.makeId(), grade: { messageId, quality: grade },
          ...(snapshot().currentItem ? { itemKey: reviewItemKey(snapshot().currentItem!) } : {}) };
        save();
        if (interrupted(op)) return true;
        await flushPending(op);
        return true;
      } finally {
        if (owns(op)) { busy = false; refresh(); changed(); }
      }
    },

    /** Retry either the failed grade or the pending conversation write, never both. */
    async retry(): Promise<boolean> {
      if (busy) return false;
      if (!pending) return lastGrade ? this.grade(lastGrade.messageId, lastGrade.quality) : error === reviewChatCopy.itemChanged ? this.start() : false;
      if (ownerId !== deps.ownerId() || sessionId && deps.sessionId() !== sessionId) return false;
      refresh();
      if (!pending) return false;
      const op = operation();
      busy = true; error = ""; changed();
      try { return await flushPending(op); }
      finally { if (owns(op)) { busy = false; refresh(); changed(); } }
    },

    /** "Stop for now" (the bar, or the learner typing it): the round pauses on this device and a line says how far it got. */
    async stop(options: { learnerLine?: string } = {}): Promise<boolean> {
      if (busy || pending || !isHere()) return false;
      const op = operation();
      busy = true; changed();
      try {
        pending = { kind: "stop", messageId: deps.makeId(),
          ...(options.learnerLine?.trim() ? { lead: { text: options.learnerLine.trim(), id: deps.makeId() } } : {}) };
        save();
        return await flushPending(op);
      } finally {
        if (owns(op)) { busy = false; refresh(); changed(); }
      }
    },

    /** Review data for the next teacher turn: the item on screen while a round runs here, otherwise today's due count. */
    requestContext(): { reviewItem?: ReviewItem; dueReviewCount?: number } {
      const state = snapshot();
      if (isHere() && hasCurrentIdentity() && state.phase === "active" && currentContent) {
        const item = reviewItemForRequest(currentContent, state.currentIndex + 1, state.queue.length);
        if (item) return { reviewItem: item };
      }
      const due = deps.items().due.length;
      return due > 0 ? { dueReviewCount: due } : {};
    },

    /** Whether a message is the item on screen (its rating buttons are live). */
    isCurrent(messageId: string): boolean {
      return isHere() && hasCurrentIdentity() && snapshot().phase === "active" && messageId === currentMessageId;
    },

    /** Refills the on-screen item after a reload (the content cache is in memory only). */
    async restoreCurrent(messages: readonly unknown[]): Promise<void> {
      if (busy || !isHere() || currentContent) return;
      const message = messages.find(candidate => (candidate as { id?: unknown })?.id === currentMessageId);
      const mark = reviewMarkOf(message);
      const item = snapshot().currentItem;
      if (!mark || !item || mark.kind !== item.kind || mark.id !== item.id || mark.grade !== undefined) {
        generation += 1; pause(); changed(); return;
      }
      const op = operation();
      const content = await contentFor(item, op);
      if (interrupted(op)) return;
      if (!content) pause();
      else { currentContent = content; currentItemKey = reviewItemKey(item); }
      changed();
    },

    snapshot,
  };
}

function firstLine(value: string): string {
  const line = String(value || "").split(/\r?\n/).map(part => part.trim()).find(Boolean) || "";
  return line.length > 40 ? `${Array.from(line).slice(0, 40).join("")}…` : line;
}

export type ReviewChatSession = ReturnType<typeof createReviewChatSession>;

/** localStorage store, one key per account. A broken or foreign record reads as none. */
export function localReviewChatStore(storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null = typeof localStorage === "undefined" ? null : localStorage): ReviewChatStore {
  const key = (ownerId: string) => `studywam-review-chat-v1:${ownerId}`;
  return {
    read(ownerId) {
      try {
        const raw = storage?.getItem(key(ownerId));
        const value = raw ? JSON.parse(raw) as ReviewChatCheckpoint : null;
        return value && value.version === 1 && value.ownerId === ownerId ? value : null;
      } catch { return null; }
    },
    write(checkpoint) {
      try { storage?.setItem(key(checkpoint.ownerId), JSON.stringify(checkpoint)); } catch { /* the round still works for this visit */ }
    },
    clear(ownerId) {
      try { storage?.removeItem(key(ownerId)); } catch { /* nothing to clear */ }
    },
  };
}
