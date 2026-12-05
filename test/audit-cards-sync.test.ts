import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";
import { indexedDB } from "fake-indexeddb";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import type useFlashcardActions from "../src/flashcards/useFlashcardActions.ts";
import type { StudyCard } from "../src/study/runtimeTypes.ts";
import { mergeGeneratedCards } from "../src/flashcards/generatedCardStorage.ts";
import { mergeCloudStudyRecords } from "../src/cloudStudySync.ts";
import { getWrongBookImage, saveWrongBookImages, deleteWrongBookImages } from "../src/localStudyStorage.ts";

Object.defineProperty(globalThis, "indexedDB", { value: indexedDB, configurable: true });

/** Exercise the real nested callback with controllable I/O, without loading the application shell. */
async function callback(file: string, name: string, hook = false) {
  const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
  const start = source.indexOf(`  const ${name} = `);
  const end = source.indexOf(hook ? "\n  }, [" : "\n  };", start);
  assert.ok(start >= 0 && end > start);
  const extracted = source.slice(start, end) + (hook ? "\n  });" : "\n  };");
  return (await transform(extracted, { loader: "tsx", format: "esm", target: "es2022" })).code;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test("generated cards merge into the latest list after notebook selection, preserving sync edits and deletions", async () => {
  const code = await callback("src/App.tsx", "saveGeneratedCardsToNotebook");
  const choice = deferred<{ notebookId: string; sectionId: null } | null>();
  let cards: StudyCard[] = [{ id: "reviewed", reviewCount: 0 }, { id: "deleted" }];
  let marked = 0;
  const save = runInNewContext(`${code}\nsaveGeneratedCardsToNotebook`, {
    flashcards: cards, currentSubjectLabel: "math", notebooksCopy: { subjectNames: { general: "General" } },
    SUBJECTS: { math: { label: "math" } }, DEFAULT_SUBJECT: "math", displayTerm: (value: string) => value,
    notebookPicker: { request: () => choice.promise, markSaved: () => { marked++; } }, mergeGeneratedCards,
    persistFlashcards: (next: StudyCard[] | ((current: StudyCard[]) => StudyCard[])) => {
      cards = typeof next === "function" ? next(cards) : next; return true;
    },
  }) as (generated: StudyCard[]) => Promise<boolean>;
  const pending = save([{ id: "generated", subject: "math" }]);
  cards = [{ id: "reviewed", reviewCount: 1 }, { id: "synced" }];
  choice.resolve({ notebookId: "book", sectionId: null });
  assert.equal(await pending, true);
  assert.equal(cards.map(card => card.id).join(","), "generated,reviewed,synced");
  assert.equal(cards.find(card => card.id === "reviewed")?.reviewCount, 1);
  assert.equal(cards[0].notebookId, "book");
  assert.equal(marked, 1);
});

test("card persistence calculates updates from the current ref and rolls back a failed write without cloud publication", async () => {
  const code = await callback("src/study/StudyDataProvider.tsx", "persistFlashcards", true);
  const latest = [{ id: "newer", reviewCount: 2 }];
  const ref = { current: latest };
  let rendered = latest;
  let scheduled = 0;
  const save = runInNewContext(`${code}\npersistFlashcards`, {
    useCallback: (fn: unknown) => fn, isCurrentOwner: () => true, ownerId: "owner", flashcardsRef: ref,
    setFlashcards: (value: typeof latest) => { rendered = value; },
    writeAccountStorageValue: () => { throw new Error("quota"); }, ACCOUNT_LOCAL_STORAGE_KEYS: { flashcards: "cards" },
    cloud: { schedule: () => { scheduled++; } },
  }) as (next: (current: StudyCard[]) => StudyCard[]) => boolean;
  let observed: StudyCard[] | undefined;
  assert.equal(save(current => { observed = current; return [{ id: "generated" }, ...current]; }), false);
  assert.equal(observed, latest);
  assert.equal(ref.current, latest);
  assert.equal(rendered, latest);
  assert.equal(scheduled, 0);
});

for (const saved of [false, true]) {
  test(`manual card creation preserves input on failure and clears it only on success (${saved})`, async () => {
    const loaded = await loadRuntimeHook<typeof useFlashcardActions>("src/flashcards/useFlashcardActions.ts", {});
    try {
      let cleared = false;
      let error = "old error";
      let cards: StudyCard[] = [{ id: "latest" }];
      const actions = loaded.hook({
        flashcards: [], persistFlashcards: next => {
          if (saved) cards = typeof next === "function" ? next(cards) : next;
          return saved;
        },
        setLocalStorageError: next => { error = typeof next === "function" ? next(error) : next; },
        cardFront: "Question", cardBack: "Answer", cardSubject: "math", cardChapter: "Chapter",
        clearCardDraft: () => { cleared = true; }, hideRevealed: () => {}, revealCard: () => {},
      });
      assert.equal(actions.addFlashcard(), saved);
      assert.equal(cleared, saved);
      assert.equal(Boolean(error), !saved);
      assert.equal(cards.at(-1)?.id, "latest");
      if (saved) { assert.equal(cards[0].front, "Question"); assert.equal(cards[0].back, "Answer"); }
      else assert.equal(cards.length, 1);
    } finally { await loaded.close(); }
  });
}

for (const edited of [true, false]) {
  test(`remote deletion preserves cached bytes while the final merge resolves concurrent local edits (${edited})`, async () => {
    const code = await callback("src/study/StudyDataProvider.tsx", "applyCloudRemoteRecords", true);
    const ownerId = `audit-sync-${edited}`;
    const imageId = "question-image";
    await saveWrongBookImages({ ownerId, images: [{ id: imageId, blob: new Blob(["original question"], { type: "image/png" }) }] });
    const entry = { id: "question", problem: "original", imageId, subject: "math", updatedAt: "2026-10-29T01:00:00Z" };
    const entriesRef = { current: [entry] };
    const waiting = deferred<void>();
    const started = deferred<void>();
    const historySessionsRef = { current: [{ id: "history", historyType: "chat", subject: "math", updatedAt: "2026-10-29T01:00:00Z", messages: [] }] };
    const records = ["mistake", "history"].map(recordType => ({ recordType, localId: recordType === "mistake" ? "question" : "history", subject: "math", updatedAt: "2026-10-29T02:00:00Z", deletedAt: "2026-10-29T02:00:00Z", payload: {} }));
    const noop = () => {};
    const apply = runInNewContext(`${code}\napplyCloudRemoteRecords`, {
      useCallback: (fn: unknown) => fn, ownerId, runtimeRef: { current: { ownerId } }, storageReadableRef: { current: true },
      entriesRef, notebooksRef: { current: [] }, flashcardsRef: { current: [] }, historySessionsRef, customChaptersRef: { current: {} },
      mergeCloudRecords: mergeCloudStudyRecords, assertCurrentRuntime: noop, migrateEntry: (value: unknown) => value,
      applyLegacyHistorySummary: async () => { started.resolve(); await waiting.promise; },
      deleteWrongBookImages, entryImageIds: (value: typeof entry) => [value.imageId],
      persistStudyBackupLocalData: noop, createAccountStorageAdapter: () => ({}),
      setEntries: noop, setFlashcards: noop, setNotebooks: noop, refreshLocalStudyData: async () => [],
      buildCloudRecords: (value: unknown) => value,
    }) as (records: unknown[]) => Promise<unknown>;
    const pending = apply(records);
    await started.promise;
    if (edited) entriesRef.current = [{ ...entry, problem: "newer edit", updatedAt: "2026-10-29T03:00:00Z" }];
    waiting.resolve();
    await pending;
    assert.equal(entriesRef.current.length, edited ? 1 : 0);
    if (edited) assert.equal(entriesRef.current[0].problem, "newer edit");
    const stored = await getWrongBookImage(ownerId, imageId);
    assert.ok(stored?.blob);
    assert.equal(await stored.blob.text(), "original question");
  });
}
