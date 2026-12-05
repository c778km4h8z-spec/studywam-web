import { useEffect, useMemo, useReducer, useRef } from "react";
import type { ReviewItemView } from "../review/reviewQueue.ts";
import type { StudyCard, WrongBookEntry } from "../study/runtimeTypes.ts";
import { visibleStuckPoint } from "../study/stuckPoint.ts";
import { storedProblemText } from "../study/questionLabel.ts";
import { redoImageIds } from "../solve/redoImageIds.ts";
import { restoreRedoImages } from "../solve/restoreRedoImages.ts";
import { getWrongBookImage } from "../localStudyStorage.ts";
import { makeMessageId } from "../messageId.ts";
import { reviewChatCopy } from "../copy/reviewChat.ts";
import { createReviewChatSession, localReviewChatStore, type ApplyPageMessages, type ReviewChatSession, type ReviewChatView } from "./reviewChatSession.ts";
import type { ReviewChatContent, ReviewChatImage } from "./reviewChatModel.ts";

export type ReviewChatDeps = {
  ownerId: string;
  /** Study data and history are loaded (a saved round is read only then). */
  ready: boolean;
  entries: readonly WrongBookEntry[];
  flashcards: readonly StudyCard[];
  historySessions: readonly unknown[];
  /** buildReviewQueue's lists (useReviewRuntime().reviewModel): every item, and today's due items the plan can run. */
  items: readonly ReviewItemView[];
  dueItems: readonly ReviewItemView[];
  updateCardReview: (id: string, quality: number) => boolean;
  updateWrongReview: (id: string, quality: number) => boolean;
  canReviewCards: boolean;
  canReviewWrongBook: boolean;
  /** Fetches the entry's pictures that are not on this device from the cloud copy now (Pro / Max with backup on). Absent: not available. */
  restoreEntryImages?: (entry: WrongBookEntry) => Promise<unknown>;
  /** The teacher conversation (useSolveSession). */
  solve: { conversation: unknown[]; getActiveSessionId: () => string; applyPageMessages: ApplyPageMessages };
};

export type ReviewChatControls = {
  view: ReviewChatView;
  start: (options?: Parameters<ReviewChatSession["start"]>[0]) => Promise<boolean>;
  stop: (options?: { learnerLine?: string }) => Promise<boolean>;
  grade: (messageId: string, quality: number) => Promise<boolean>;
  retry: () => Promise<boolean>;
  isCurrent: (messageId: string) => boolean;
  requestContext: ReviewChatSession["requestContext"];
  /** A card's back, for "Show answer" under a card message (also after a reload). */
  cardBack: (cardId: string) => string;
  /** A wrong question's stuck point from last time, shown under its message. */
  stuckPoint: (entryId: string) => string;
};

/**
 * Review in the teacher conversation (F19 R2): wires the round (reviewChatSession.ts) to the study data, the existing save
 * functions and the solve conversation. Lives at App level beside useSolveSession, so leaving the page keeps the round.
 */
export default function useReviewChat(deps: ReviewChatDeps): ReviewChatControls {
  const latest = useRef(deps);
  latest.current = deps;
  const [, rerender] = useReducer((value: number) => value + 1, 0);
  const sessionRef = useRef<ReviewChatSession | null>(null);
  if (!sessionRef.current) {
    sessionRef.current = createReviewChatSession({
      ownerId: () => latest.current.ownerId,
      items: () => ({ available: latest.current.items, due: latest.current.dueItems }),
      content: item => itemContent(item, latest.current),
      persistGrade: (item, quality) => item.kind === "card"
        ? latest.current.updateCardReview(item.id, quality)
        : latest.current.updateWrongReview(item.id, quality),
      canExecute: item => item.kind === "card" ? latest.current.canReviewCards : latest.current.canReviewWrongBook,
      sessionId: () => latest.current.solve.getActiveSessionId(),
      apply: (update, options) => latest.current.solve.applyPageMessages(update, options),
      makeId: makeMessageId,
      store: localReviewChatStore(),
      title: () => reviewChatCopy.sessionTitle,
      onChange: () => rerender(),
    });
  }
  const session = sessionRef.current;

  useEffect(() => {
    if (!deps.ready || !deps.ownerId) return;
    session.load();
  }, [deps.ready, deps.ownerId, session]);

  useEffect(() => {
    if (deps.ready && deps.ownerId) session.refresh();
  }, [deps.ready, deps.ownerId, deps.items, deps.dueItems, session]);

  // After a reload the item on screen needs its card / entry again before the next teacher turn can carry it.
  const activeId = deps.solve.getActiveSessionId();
  useEffect(() => { void session.restoreCurrent(deps.solve.conversation); }, [activeId, deps.solve.conversation, session, deps.entries, deps.flashcards]);

  const cardsById = useMemo(() => new Map(deps.flashcards.map(card => [card.id, card])), [deps.flashcards]);
  const entriesById = useMemo(() => new Map(deps.entries.map(entry => [entry.id, entry])), [deps.entries]);
  return {
    view: session.view(),
    start: options => session.start(options),
    stop: options => session.stop(options),
    grade: (messageId, quality) => session.grade(messageId, quality),
    retry: () => session.retry(),
    isCurrent: messageId => session.isCurrent(messageId),
    requestContext: () => session.requestContext(),
    cardBack: cardId => String(cardsById.get(cardId)?.back || ""),
    stuckPoint: entryId => visibleStuckPoint(entriesById.get(entryId)?.stuckPoint)?.text || "",
  };
}

/** The card's two sides, or the wrong question's text, stuck point and pictures (restored the way a redo restores them). */
export async function itemContent(item: ReviewItemView, deps: ReviewChatDeps, loadImage: (ownerId: string, id: string) => Promise<{ blob?: unknown } | null> = getWrongBookImage): Promise<ReviewChatContent | null> {
  if (item.kind === "card") {
    const card = deps.flashcards.find(candidate => candidate.id === item.id);
    return card ? { kind: "card", front: String(card.front || ""), back: String(card.back || "") } : null;
  }
  const entry = deps.entries.find(candidate => candidate.id === item.id);
  if (!entry) return null;
  const ownerId = deps.ownerId;
  let images: ReviewChatImage[] = [];
  let missingImages = 0;
  const ids = redoImageIds(entry as never, deps.historySessions as never, ownerId);
  if (ids.length) {
    const load = async () => {
      try {
        const restored = await restoreRedoImages(ids, id => loadImage(ownerId, id));
        images = restored.images.map(image => ({ dataUrl: image.dataUrl, mediaType: image.mediaType, base64: image.base64 }));
        missingImages = ids.length - images.length;
      } catch { images = []; missingImages = ids.length; }
    };
    await load();
    // The periodic cloud sync may not have brought this entry's pictures yet (a new browser, or review started right after opening
    // the app): ask for them now, once, instead of sending the teacher a question whose picture is missing.
    if (missingImages > 0 && deps.restoreEntryImages) {
      try { await deps.restoreEntryImages(entry); await load(); } catch { /* the page says the picture is missing */ }
    }
  }
  return {
    kind: "wrong",
    problem: storedProblemText(entry.problem),
    ...(visibleStuckPoint(entry.stuckPoint)?.text ? { stuckPoint: visibleStuckPoint(entry.stuckPoint)!.text } : {}),
    images,
    ...(missingImages > 0 ? { missingImages } : {}),
  };
}
