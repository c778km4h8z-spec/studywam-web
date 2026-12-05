import { useEffect, useRef, useState } from "react";
import { useFeatureAuth } from "../community/useFeatureAuth.ts";
import { featureRequest } from "../community/request.ts";
import { getWrongBookImage } from "../localStudyStorage.ts";
import { readStoredImage } from "../images/imageCompression.ts";
import MathText from "../ui/MathText.tsx";
import Pagination from "../ui/Pagination.tsx";
import usePagedSection from "../ui/usePagedSection.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import {
  materializeCards,
  CARD_GENERATED_CARD_LIMIT,
  MAX_CARD_IMAGES,
  MAX_CARD_SOURCES,
  MAX_GENERATED_CARDS,
  generatedCardKey,
  type GeneratedCard,
} from "../../shared/cardGeneration.ts";
import { flashcardsCopy } from "../copy/flashcards.ts";
import { displayTerm } from "../i18n/terms.ts";
import { MIXED_REVIEW_CHAPTER, SUBJECT_LABELS } from "../study/subjects.ts";
import { reviewCardExperienceEnabled } from "../review/reviewCardFeature.ts";
import { captureCardReviewOrigin, withCardReviewOrigin, type CardReviewOrigin } from "./cardReviewOrigin.ts";
export type Entry = {
  id: string;
  problem: string;
  subject: string;
  chapter: string;
  imageIds?: string[];
  imageId?: string;
  historySessionId?: string;
  stuckPoint?: unknown;
};
type Job = {
  id: string;
  status: string;
  cards: GeneratedCard[];
  subject: string;
  chapter: string;
  note: string;
  created_at: string;
  source_id?: string;
};
type GeneratedCardRef = {
  job: Job;
  index: number;
  jobId: string;
  cardKey: string;
};
type Props = {
  selectedEntries: Entry[];
  onChooseSources: () => void;
  allFree: boolean;
  paid: boolean;
  onSave: (cards: ReturnType<typeof materializeCards>) => Promise<boolean | null>;
  onUsageChange: () => unknown;
};
// 发给服务端的学科是存储用的中文标签；「其他」学科照旧发原键。
const subjects: Record<string, string> = Object.fromEntries(
  Object.entries(SUBJECT_LABELS).filter(([key]) => key !== "general"),
);
const GENERATED_RECORD_PAGE_SIZE = 2;
const GENERATED_RECORD_PAGE_LIMIT = 10;
const GENERATED_RECORD_DISPLAY_LIMIT = GENERATED_RECORD_PAGE_SIZE * GENERATED_RECORD_PAGE_LIMIT;

function cardKey(job: Job, card: GeneratedCard, index: number) {
  return generatedCardKey(job.id, index, card);
}

function decorateJobs(rawJobs: unknown): Job[] {
  const jobs = Array.isArray(rawJobs) ? rawJobs : [];
  let remaining = CARD_GENERATED_CARD_LIMIT;
  return jobs
    .map((job) => {
      const rawCards = Array.isArray((job as Job)?.cards) ? (job as Job).cards : [];
      const cards = (job as Job)?.status === "succeeded"
        ? rawCards.slice(0, Math.max(0, remaining))
        : rawCards;
      if ((job as Job)?.status === "succeeded") remaining -= cards.length;
      return {
        ...(job as Job),
        cards: cards.map((card, index) => ({
          ...(card || {}),
          generatedId: generatedCardKey((job as Job).id, index, card || {}),
        })),
      };
    })
    .filter((job) => job.status !== "succeeded" || job.cards.length > 0);
}

function removeCardRefs(jobs: Job[], refs: Array<{ jobId: string; cardKey: string }>) {
  const keysByJob = new Map<string, Set<string>>();
  refs.forEach(({ jobId, cardKey: key }) => {
    if (!keysByJob.has(jobId)) keysByJob.set(jobId, new Set());
    keysByJob.get(jobId)?.add(key);
  });
  return jobs
    .map((job) => ({
      ...job,
      cards: keysByJob.has(job.id)
        ? job.cards.filter((card, index) => !keysByJob.get(job.id)?.has(cardKey(job, card, index)))
        : job.cards,
    }))
    .filter((job) => job.status !== "succeeded" || job.cards.length > 0);
}
export default function CardGenerator({
  selectedEntries,
  onChooseSources,
  allFree,
  paid,
  onSave,
  onUsageChange,
}: Props) {
  const { accessToken, refreshSession, user } = useFeatureAuth();
  const [count, setCount] = useState(3),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [jobs, setJobs] = useState<Job[]>([]),
    [manageMode, setManageMode] = useState(false),
    [selectedCardKeys, setSelectedCardKeys] = useState<Set<string>>(() => new Set()),
    [savedCardKeys, setSavedCardKeys] = useState<Set<string>>(() => new Set()),
    [actionBusy, setActionBusy] = useState(""),
    [replacePending, setReplacePending] = useState<Record<string, { operationId: string; oldFront: string }>>({});
  const pendingId = useRef<string | null>(null),
    alive = useRef(true),
    lock = useRef(false),
    pollNeeded = useRef(true),
    replaceOperationIds = useRef(new Map<string, string>()),
    replacePendingRef = useRef(replacePending);
  const options = { accessToken, getSession: refreshSession };
  const reviewOrigins = useRef(new Map<string, CardReviewOrigin>());
  useEffect(() => { reviewOrigins.current.clear(); }, [user?.id]);
  useEffect(() => {
    replacePendingRef.current = replacePending;
  }, [replacePending]);
  useEffect(() => {
    alive.current = true;
    const c = new AbortController();
    let fetching = false;
    const load = async () => {
      if (fetching || c.signal.aborted) return;
      fetching = true;
      try {
        const d = await featureRequest(
          "card-generation",
          { action: "list" },
          { ...options, signal: c.signal },
        );
        if (!c.signal.aborted) {
          const nextJobs = decorateJobs(d.jobs);
          const nextReplacements = Array.isArray(d.replacements) ? d.replacements : null;
          setJobs(nextJobs);
          const cardByKey = new Map(
            nextJobs.flatMap((job) => job.cards.map((card, index) => [
              cardKey(job, card, index),
              card,
            ])),
          );
          const replacementById = nextReplacements
            ? new Map(nextReplacements.map((replacement: any) => [replacement.id, replacement]))
            : null;
          const currentPending = replacePendingRef.current;
          const nextPending: Record<string, { operationId: string; oldFront: string }> = {};
          let replacementNotice = "";
          Object.entries(currentPending).forEach(([key, pending]) => {
            const found = cardByKey.get(key);
            const replacement = replacementById?.get(pending.operationId) as any;
            if (!found) return;
            if (replacement?.status === "failed") {
              replacementNotice = replacement.note || flashcardsCopy.regenerateFailed;
              return;
            }
            if (replacement?.status === "succeeded") {
              for (const [operationKey, operationId] of replaceOperationIds.current) {
                if (operationId === pending.operationId) replaceOperationIds.current.delete(operationKey);
              }
              replacementNotice = flashcardsCopy.regenerated;
              return;
            }
            if (String(found.front || "") !== pending.oldFront) return;
            nextPending[key] = pending;
          });
          setReplacePending(nextPending);
          if (replacementNotice) setNotice(replacementNotice);
          pollNeeded.current = nextJobs.some((j) => ["queued", "running"].includes(j.status))
            || Object.keys(nextPending).length > 0
            || Boolean(nextReplacements?.some((replacement: any) => ["queued", "running"].includes(replacement.status)));
        }
      } catch (e) {
        if (!c.signal.aborted) setError((e as Error).message);
      } finally {
        fetching = false;
      }
    };
    void load();
    const timer = setInterval(() => {
      if (pollNeeded.current) void load();
    }, 3000);
    return () => {
      alive.current = false;
      c.abort();
      clearInterval(timer);
    };
  }, [(user as { id: string } | null)?.id, accessToken]);
  const active = jobs.some((j) => ["queued", "running"].includes(j.status));
  const generatedRecordJobs = jobs.slice(0, GENERATED_RECORD_DISPLAY_LIMIT);
  const generatedRecordIds = jobs.map((job) => job.id).join("|");
  const generatedRecordPage = usePagedSection(
    generatedRecordJobs,
    GENERATED_RECORD_PAGE_SIZE,
    `${(user as { id: string } | null)?.id || ""}|${generatedRecordIds}`,
  );
  const allCardRefs = (): GeneratedCardRef[] => generatedRecordJobs.flatMap((job) => job.cards.map((card, index) => ({
    job,
    index,
    jobId: job.id,
    cardKey: cardKey(job, card, index),
  })));
  const cardRefs = allCardRefs();
  const visibleRecordIds = new Set(generatedRecordPage.items.map((job: Job) => job.id));
  const visibleCardRefs = cardRefs.filter((ref) => visibleRecordIds.has(ref.jobId));
  const selectedRefs = cardRefs.filter((ref) => selectedCardKeys.has(ref.cardKey));
  const unsavedSelectedCount = selectedRefs.filter((ref) => !savedCardKeys.has(ref.cardKey)).length;

  function setCardSelection(key: string, selected: boolean) {
    setSelectedCardKeys((current) => {
      const next = new Set(current);
      if (selected) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  async function deleteCards(refs: Array<{ jobId: string; cardKey: string }>, confirmation?: string) {
    if (refs.length === 0) return;
    if (confirmation && !window.confirm(confirmation)) return;
    const deleteRefs = refs.map(({ jobId, cardKey: key }) => ({ jobId, cardKey: key }));
    setActionBusy("delete");
    setError("");
    try {
      await featureRequest("card-generation", { action: "delete_cards", refs: deleteRefs }, options);
      setJobs((old) => removeCardRefs(old, deleteRefs));
      setSelectedCardKeys(new Set());
      setNotice(flashcardsCopy.recordsDeleted(deleteRefs.length));
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      if (alive.current) setActionBusy("");
    }
  }

  async function clearCards() {
    if (!window.confirm(flashcardsCopy.clearConfirm)) return;
    setActionBusy("clear");
    setError("");
    try {
      await featureRequest("card-generation", { action: "clear_cards" }, options);
      setJobs((old) => old.filter((job) => ["queued", "running"].includes(job.status)));
      setSelectedCardKeys(new Set());
      setNotice(flashcardsCopy.cleared);
    } catch (requestError) {
      setError((requestError as Error).message);
    } finally {
      if (alive.current) setActionBusy("");
    }
  }

  async function regenerateCard(job: Job, card: GeneratedCard, index: number) {
    const key = cardKey(job, card, index);
    const operationKey = `${job.id}:${key}`;
    const operationId = replaceOperationIds.current.get(operationKey) || crypto.randomUUID();
    replaceOperationIds.current.set(operationKey, operationId);
    setReplacePending((current) => ({
      ...current,
      [key]: { operationId, oldFront: String(card.front || "") },
    }));
    setError("");
    setNotice(flashcardsCopy.regenerating);
    pollNeeded.current = true;
    try {
      const data = await featureRequest(
        "card-generation",
        { action: "regenerate", id: operationId, jobId: job.id, cardKey: key },
        options,
      );
      if (data.replacement?.status === "failed") {
        replaceOperationIds.current.delete(operationKey);
        setReplacePending((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
        setError(data.replacement.note || flashcardsCopy.regenerateFailed);
        return;
      }
      void onUsageChange?.();
      setNotice(flashcardsCopy.regenerateSubmitted);
    } catch (requestError) {
      if ((requestError as { reason?: string }).reason !== "network_error")
        setError((requestError as Error).message);
      setNotice(flashcardsCopy.regenerateReconnecting);
    }
  }

  async function generate(e: React.FormEvent) {
    e.preventDefault();
    if (lock.current || active) return;
    if (selectedEntries.length < 1 || selectedEntries.length > MAX_CARD_SOURCES)
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const sourcePayloads = await Promise.all(
        selectedEntries.map(async (entry) => {
          const ids = entry.imageIds?.length
            ? entry.imageIds
            : entry.imageId
              ? [entry.imageId]
              : [];
          const images = await Promise.all(
            ids.map(async (id) => {
              const stored = await getWrongBookImage(user?.id, id);
              if (!stored?.blob)
                throw new Error(
                  flashcardsCopy.imageMissing,
                );
              const image = await readStoredImage(stored.blob);
              return image.dataUrl;
            }),
          );
          return {
            id: entry.id,
            problem: entry.problem,
            chapter: entry.chapter,
            images,
          };
        }),
      );
      const imageCount = sourcePayloads.reduce(
        (sum, sourceEntry) => sum + sourceEntry.images.length,
        0,
      );
      if (imageCount > MAX_CARD_IMAGES)
        throw new Error(
          flashcardsCopy.tooManyImages(imageCount, MAX_CARD_IMAGES),
        );
      if (!alive.current) return;
      pendingId.current ||= crypto.randomUUID();
      if (reviewCardExperienceEnabled && !reviewOrigins.current.has(pendingId.current)) reviewOrigins.current.set(pendingId.current, captureCardReviewOrigin(selectedEntries[0]));
      const chapters = [...new Set(selectedEntries.map((entry) => entry.chapter).filter(Boolean))];
      const sourceSubject = selectedEntries[0];
      const d = await featureRequest(
        "card-generation",
        {
          action: "submit",
          id: pendingId.current,
          sources: sourcePayloads,
          chapter: chapters.length === 1 ? chapters[0] : MIXED_REVIEW_CHAPTER,
          subject: subjects[sourceSubject.subject] || sourceSubject.subject,
          count,
        },
        options,
      );
      if (!alive.current) return;
      pollNeeded.current = true;
      setJobs((old) => decorateJobs([d.job, ...old.filter((j) => j.id !== d.job.id)]));
      pendingId.current = null;
      setNotice(flashcardsCopy.submitted);
    } catch (e) {
      if (alive.current) {
        const reason = (e as Error & { reason?: string }).reason;
        if (reason === "network_error") {
          pollNeeded.current = true;
          setNotice(flashcardsCopy.reconnecting);
        }
        setError((e as Error).message);
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  function materializeRefs(refs: GeneratedCardRef[]) {
    return refs.flatMap((ref) => {
      const rawCard = materializeCards(ref.job)[ref.index];
      const card = rawCard && withCardReviewOrigin(rawCard, ref.job, reviewCardExperienceEnabled, reviewOrigins.current.get(ref.job.id));
      return card ? [{ ref, card }] : [];
    });
  }

  async function saveCard(ref: GeneratedCardRef) {
    if (savedCardKeys.has(ref.cardKey)) {
      setNotice(flashcardsCopy.alreadyAdded);
      return;
    }
    const materialized = materializeRefs([ref]);
    if (!materialized.length) {
      setError(flashcardsCopy.cannotAdd);
      return;
    }
    setActionBusy("save");
    setError("");
    try {
      const saved = await onSave(materialized.map(({ card }) => card));
      if (saved === null) return;
      if (!saved) {
        setError(
          flashcardsCopy.noSpace,
        );
        return;
      }
      setSavedCardKeys((current) => new Set(current).add(ref.cardKey));
      setNotice(flashcardsCopy.addedOne);
      void onUsageChange();
    } finally {
      if (alive.current) setActionBusy("");
    }
  }

  async function saveSelectedCards() {
    const refs = allCardRefs().filter((ref) => selectedCardKeys.has(ref.cardKey));
    if (refs.length === 0) return;
    const refsToSave = refs.filter((ref) => !savedCardKeys.has(ref.cardKey));
    if (refsToSave.length === 0) {
      setNotice(flashcardsCopy.allAdded);
      return;
    }
    const materialized = materializeRefs(refsToSave);
    if (!materialized.length) {
      setError(flashcardsCopy.cannotAddSelected);
      return;
    }
    setActionBusy("save");
    setError("");
    try {
      const saved = await onSave(materialized.map(({ card }) => card));
      if (saved === null) return;
      if (!saved) {
        setError(
          flashcardsCopy.noSpace,
        );
        return;
      }
      setSavedCardKeys((current) => {
        const next = new Set(current);
        materialized.forEach(({ ref }) => next.add(ref.cardKey));
        return next;
      });
      setSelectedCardKeys(new Set());
      setNotice(flashcardsCopy.addedMany(materialized.length));
      void onUsageChange();
    } finally {
      if (alive.current) setActionBusy("");
    }
  }
  return (
    <section className="community-panel">
      <h2>{flashcardsCopy.title}</h2>
      <p>
        {allFree
          ? flashcardsCopy.freeNote
          : flashcardsCopy.paidNote}
      </p>
      {!paid && !allFree ? (
        <p>{flashcardsCopy.needsPlan}</p>
      ) : (
        <form onSubmit={generate}>
          <div className="msc-practice-heading">
            <div>
              <strong>{flashcardsCopy.selectedSources(selectedEntries.length)}</strong>
              <p className="msc-meta">{flashcardsCopy.sourcesHint(MAX_CARD_SOURCES)}</p>
            </div>
            <button
              type="button"
              className="msc-btn msc-btn-ghost msc-btn-sm"
              disabled={busy || active}
              onClick={() => {
                pendingId.current = null;
                onChooseSources();
              }}
            >
              {selectedEntries.length ? notebooksCopy.cardGenerator.reselect : notebooksCopy.cardGenerator.selectFromShelf}
            </button>
          </div>
          {selectedEntries.length > 0 && (
            <ul className="msc-practice-selected">
              {selectedEntries.map((entry) => (
                <li key={entry.id}>
                  <div className="msc-source-entry-line">
                    <span>{displayTerm(entry.chapter)} · {String(entry.problem || flashcardsCopy.imageQuestion).slice(0, 50)}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="community-actions">
            <div className="msc-count-field">
              <label htmlFor="card-count">{flashcardsCopy.maxCount}</label>
              <select
                id="card-count"
                className="msc-input"
                value={count}
                disabled={busy || active}
                onChange={(e) => {
                  setCount(Number(e.target.value));
                  pendingId.current = null;
                }}
              >
                {Array.from({ length: MAX_GENERATED_CARDS }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {flashcardsCopy.countOption(i + 1)}
                  </option>
                ))}
              </select>
            </div>
            <button
              className="msc-btn msc-btn-primary"
              disabled={busy || active || selectedEntries.length === 0}
            >
              {busy
                ? flashcardsCopy.submitting
                : active
                  ? flashcardsCopy.running
                  : allFree
                    ? flashcardsCopy.generateFree
                    : flashcardsCopy.generate}
            </button>
          </div>
          <p>
            {flashcardsCopy.disclaimer}
          </p>
        </form>
      )}
      {error && (
        <p role="alert" className="community-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <details open={active || manageMode} className="msc-generated-shelf">
        <summary>
          {flashcardsCopy.records(generatedRecordJobs.length, GENERATED_RECORD_PAGE_SIZE, GENERATED_RECORD_PAGE_LIMIT)}
        </summary>
        <div className="msc-generated-toolbar" aria-label={flashcardsCopy.recordsToolbar}>
          <div className="community-actions">
            <button
              type="button"
              className="msc-btn msc-btn-ghost msc-btn-sm"
              onClick={() => {
                setManageMode((current) => !current);
                setSelectedCardKeys(new Set());
              }}
            >
              {manageMode ? flashcardsCopy.manageDone : flashcardsCopy.manage}
            </button>
            <button
              type="button"
              className="msc-btn msc-btn-danger msc-btn-sm"
              disabled={actionBusy !== "" || jobs.length === 0}
              onClick={clearCards}
            >
              {flashcardsCopy.clearRecords}
            </button>
          </div>
          {manageMode && (
            <div className="msc-generated-selection-bar">
              <button
                type="button"
                className="msc-btn msc-btn-ghost msc-btn-sm"
                onClick={() => setSelectedCardKeys(new Set(visibleCardRefs.map((ref) => ref.cardKey)))}
              >
                {flashcardsCopy.selectPage}
              </button>
              <span className="msc-meta">
                {flashcardsCopy.selectedCount(
                  selectedCardKeys.size,
                  selectedCardKeys.size > 0 && unsavedSelectedCount !== selectedCardKeys.size ? unsavedSelectedCount : null,
                )}
              </span>
              <button
                type="button"
                className="msc-btn msc-btn-primary msc-btn-sm"
                disabled={selectedCardKeys.size === 0 || actionBusy !== ""}
                onClick={saveSelectedCards}
              >
                {flashcardsCopy.addSelected}
              </button>
              <button
                type="button"
                className="msc-btn msc-btn-danger msc-btn-sm"
                disabled={selectedCardKeys.size === 0 || actionBusy !== ""}
                onClick={() => deleteCards(
                  selectedRefs,
                  flashcardsCopy.deleteSelectedConfirm,
                )}
              >
                {flashcardsCopy.deleteSelected}
              </button>
            </div>
          )}
        </div>
        {generatedRecordPage.items.map((job: Job) => (
          <article key={job.id} className="community-row">
            <div className="msc-generated-toolbar">
              <strong>{displayTerm(job.subject)} · {displayTerm(job.chapter)}</strong>
              {manageMode && job.status !== "succeeded" && (
                <button
                  type="button"
                  className="msc-btn msc-btn-danger msc-btn-sm"
                  disabled={actionBusy !== ""}
                  onClick={async () => {
                    if (!window.confirm(flashcardsCopy.deleteRecordConfirm)) return;
                    setActionBusy("delete-record");
                    setError("");
                    try {
                      await featureRequest("card-generation", { action: "delete_records", jobIds: [job.id] }, options);
                      setJobs((old) => old.filter((item) => item.id !== job.id));
                      setNotice(flashcardsCopy.recordDeleted);
                    } catch (requestError) {
                      setError((requestError as Error).message);
                    } finally {
                      if (alive.current) setActionBusy("");
                    }
                  }}
                >
                  {flashcardsCopy.deleteRecord}
                </button>
              )}
            </div>
            <p>
              {job.status === "queued"
                ? flashcardsCopy.jobQueued
                : job.status === "running"
                  ? flashcardsCopy.jobRunning
                  : job.status === "failed"
                    ? flashcardsCopy.jobFailed
                    : flashcardsCopy.jobDone(job.cards?.length || 0)}
            </p>
            {job.note && <p>{job.note}</p>}
            {job.status === "succeeded" && job.cards?.length > 0 && (
              <>
                <details open={manageMode}>
                  <summary>{flashcardsCopy.checkCards}</summary>
                  {job.cards.map((c: GeneratedCard, i: number) => {
                    const currentCardKey = cardKey(job, c, i);
                    const isSaved = savedCardKeys.has(currentCardKey);
                    const ref = { job, index: i, jobId: job.id, cardKey: currentCardKey };
                    return (
                      <div className={`community-preview msc-generated-question${manageMode ? " is-managing" : ""}`} key={currentCardKey}>
                        {manageMode && (
                          <label className="msc-generated-checkbox">
                            <input
                              type="checkbox"
                              checked={selectedCardKeys.has(currentCardKey)}
                              onChange={(event) => setCardSelection(currentCardKey, event.target.checked)}
                              aria-label={flashcardsCopy.selectCard(i + 1)}
                            />
                            <span>{isSaved ? flashcardsCopy.added : flashcardsCopy.select}</span>
                          </label>
                        )}
                        <strong><MathText text={c.front} /></strong>
                        <p className="community-message"><MathText text={c.back} /></p>
                        {!manageMode && (
                          <div className="community-actions msc-generated-actions">
                            <button
                              type="button"
                              className={`msc-btn ${isSaved ? "msc-btn-ghost" : "msc-btn-primary"} msc-btn-sm`}
                              disabled={isSaved || actionBusy !== ""}
                              onClick={() => saveCard(ref)}
                            >
                              {isSaved ? flashcardsCopy.addedToCards : flashcardsCopy.addToCards}
                            </button>
                            <button
                              type="button"
                              className="msc-btn msc-btn-ghost msc-btn-sm"
                              disabled={Boolean(replacePending[currentCardKey]) || actionBusy !== ""}
                              onClick={() => regenerateCard(job, c, i)}
                            >
                              {replacePending[currentCardKey] ? flashcardsCopy.regeneratingShort : flashcardsCopy.regenerate}
                            </button>
                            <button
                              type="button"
                              className="msc-btn msc-btn-danger msc-btn-sm"
                              disabled={actionBusy !== ""}
                              onClick={() => deleteCards(
                                [{ jobId: job.id, cardKey: currentCardKey }],
                                flashcardsCopy.deleteCardConfirm,
                              )}
                            >
                              {flashcardsCopy.delete}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </details>
              </>
            )}
          </article>
        ))}
        <Pagination
          label={flashcardsCopy.recordsPager}
          idPrefix="card-generation-records"
          page={generatedRecordPage.page}
          pageCount={generatedRecordPage.pageCount}
          onChange={generatedRecordPage.setPage}
        />
      </details>
    </section>
  );
}
