import { paperUiCopy } from "../copy/paperUi.ts";
import { normalizeExplainRevisions } from "../explain/annotationModel.ts";
import { parseExplainFeedback } from "../explain/feedback.ts";
import { paperExplainCopy } from "../copy/paperExplain.ts";


import { CATEGORIES, UNCLASSIFIED_TOPIC, UNFILLED_REASON, SUBJECTS, DEFAULT_SUBJECT, OTHER_TERM, MISSED_APPROACH_REASON } from "../study/subjects.ts";

import type { StudyDataRuntime } from "../study/runtimeTypes.ts";

import { cleanLabel } from "../report/wrongBookStats.ts";
import { makeLocalId } from "../history/historyImages.ts";

import { notebooksCopy } from "../copy/notebooks.ts";

import { readImagesAsCompressedBase64 } from "../images/imageCompression.ts";

import { prepareWrongBookContentEdit } from "./wrongBookContentEdit.ts";

import { normalizeWrongBookTitle } from "./wrongBookTitle.ts";

import { useAuth } from "../auth/AuthContext.tsx";

import type { PracticeJob, PracticeQuestion } from "./practiceJobs.ts";
import { normalizeDiagramForbidList, practiceForbidLabels } from "../../shared/practiceForbid.ts";

import { LocalStudyStorageError, deleteWrongBookImages, saveWrongBookImages } from "../localStudyStorage.ts";

import {
  deleteWrongBookCloudEntry,
} from "../cloudWrongBookImages.ts";

import { selectWrongBookImagesForPersistence } from "./wrongBookImagePersistence.ts";
import {
  clearStuckPoint,
  confirmAiStuckPoint,
  invalidateStuckPointForContentEdit,
  stuckPointForPersistence,
  studentStuckPoint,
} from "../study/stuckPoint.ts";

import useExplainSession from "../explain/useExplainSession.ts";
import useSolveSession from "../solve/useSolveSession.ts";

import { entryImageIds } from "../study/studyData.ts";

import useNotebookPicker, { type NotebookPickerChoice } from "../notebooks/useNotebookPicker.ts";
import { addDays, todayISO } from "../study/dates.ts";
import { wrongBookCopy } from "../copy/wrongBook.ts";
import { uiCopy } from "../copy/ui.ts";
import { displayTerm } from "../i18n/terms.ts";

export type WrongBookActionsDeps = {
  customChaptersBySubject: StudyDataRuntime["customChaptersBySubject"];
  persistCustomChapters: StudyDataRuntime["persistCustomChapters"];
  historyOwnerId: StudyDataRuntime["historyOwnerId"];
  entries: StudyDataRuntime["entries"];
  refreshLocalStudyData: StudyDataRuntime["refreshLocalStudyData"];
  setLocalStorageError: StudyDataRuntime["setLocalStorageError"];
  persist: StudyDataRuntime["persistEntries"];
  accessToken: ReturnType<typeof useAuth>["accessToken"];
  user: ReturnType<typeof useAuth>["user"];
  refreshSession: ReturnType<typeof useAuth>["refreshSession"];
  clearSession: ReturnType<typeof useAuth>["clearSession"];
  chaptersFor: (subjectKey: string) => string[];
  subject: string;
  localWrongBookImagesEnabled: boolean;
  setClassificationEditorEntryId: React.Dispatch<React.SetStateAction<string | null>>;
  setContentEditorEntryId: React.Dispatch<React.SetStateAction<string | null>>;
  solve: Pick<ReturnType<typeof useSolveSession>, "getActiveSessionId" | "linkActiveSessionToEntry" | "lastSavedEntryId" | "setSavedMsg"> & Partial<Pick<ReturnType<typeof useSolveSession>, "getActiveDiagramForbid">>;
  explain: Pick<ReturnType<typeof useExplainSession>, "problem" | "images"> & Partial<Pick<ReturnType<typeof useExplainSession>, "text" | "feedback" | "revisionHistory" | "context" | "sessionId" | "bookEntryId" | "markBookSaved" | "messages">>;
  notebookPicker: Pick<ReturnType<typeof useNotebookPicker>, "request" | "markSaved">;
};

export default function useWrongBookActions({
  customChaptersBySubject, persistCustomChapters, historyOwnerId, entries, refreshLocalStudyData, setLocalStorageError, persist, accessToken, user, refreshSession, clearSession, chaptersFor, subject, localWrongBookImagesEnabled, setClassificationEditorEntryId, setContentEditorEntryId, solve, explain, notebookPicker
}: WrongBookActionsDeps) {
  const rememberCustomChapter = (subjectKey: string, name: string) => {
    const trimmed = typeof name === "string" ? name.trim() : "";
    if (!trimmed || chaptersFor(subjectKey).includes(trimmed)) return trimmed;
    const next = {
      ...customChaptersBySubject,
      [subjectKey]: [...(customChaptersBySubject[subjectKey] || []), trimmed],
    };
    persistCustomChapters(next);
    return trimmed;
  };

  // 弹出一个输入框，一次性输入多个题目类型（用逗号、顿号或换行隔开），
  // 一次性建好一份可复用的列表，长期保存，以后每道错题都能直接从列表里选，不用重复输入
  const addCustomChapter = (subjectKey: string) => {
    const raw = window.prompt(
      wrongBookCopy.addTypesPrompt
    );
    if (!raw) return null;
    const names = raw
      .split(/[,，、\n]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (names.length === 0) return null;

    const seen = new Set(chaptersFor(subjectKey));
    const toAdd: string[] = [];
    names.forEach((name) => {
      if (!seen.has(name)) {
        seen.add(name);
        toAdd.push(name);
      }
    });

    if (toAdd.length > 0) {
      const next = {
        ...customChaptersBySubject,
        [subjectKey]: [...(customChaptersBySubject[subjectKey] || []), ...toAdd],
      };
      persistCustomChapters(next);
    }
    return names[0];
  };

  const addEntry = async (
    problem: string,
    chapter: string,
    category: string,
    subjectKey: string,
    images: Array<{ blob: Blob; [key: string]: unknown }> = [],
    linkActiveSession = false,
    classification: Record<string, unknown> = {},
    metadata: Record<string, unknown> = {},
  ) => {
    const sessionDiagramForbid = linkActiveSession && metadata.source === "generated_practice"
      && metadata.diagramForbid === undefined ? solve.getActiveDiagramForbid?.(problem) : undefined;
    const historySessionId = String(
      classification?.historySessionId
      || (linkActiveSession ? solve.getActiveSessionId() : "")
      || ""
    ).trim();
    const explicitNotebookId = typeof metadata?.notebookId === "string" && metadata.notebookId
      ? metadata.notebookId
      : "";
    let pickerChoice: NotebookPickerChoice | null = null;
    if (!explicitNotebookId) {
      const reuseKey = metadata?.source === "batch_check" && historySessionId
        ? `batch-check:${historySessionId}`
        : metadata?.source === "generated_practice" && metadata?.generatedFromJobId
          ? `generated-practice:${String(metadata.generatedFromJobId)}`
          : undefined;
      pickerChoice = await notebookPicker.request({
        subjectKey: subjectKey || DEFAULT_SUBJECT,
        // 新书名预填与按名匹配都用当前语言的学科显示名。
        subjectName: displayTerm(SUBJECTS[subjectKey || DEFAULT_SUBJECT]?.label) || notebooksCopy.subjectNames.general,
        initialReason: typeof category === "string" && category !== UNFILLED_REASON && CATEGORIES.includes(category) ? category : "",
        reuseKey,
      });
      if (!pickerChoice) return null;
      metadata = {
        ...metadata,
        notebookId: pickerChoice.notebookId,
        sectionId: pickerChoice.sectionId,
      };
      category = pickerChoice.reason;
    }
    const entryId = makeLocalId("e");
    const updatedAt = new Date().toISOString();
    const validImages = selectWrongBookImagesForPersistence(
      images,
      localWrongBookImagesEnabled,
    );
    const imageIds = validImages.map((_image, index) => `image-${entryId}-${index}`);
    // 卡点是本地认知证据，不接受 metadata 的原始对象直通存储。候选无效
    // 时只丢候选，不丢原题；真正的清洗规则集中在 study/stuckPoint.ts。
    const persistedStuckPoint = stuckPointForPersistence(metadata?.stuckPoint);
    const diagramForbid = normalizeDiagramForbidList(metadata.diagramForbid ?? sessionDiagramForbid);
    let entry;
    try {
      await saveWrongBookImages({
        ownerId: historyOwnerId,
        images: validImages.map((image, index) => ({
          id: imageIds[index],
          blob: image.blob,
        })),
      });
      entry = {
        id: entryId,
        problem,
        chapter: cleanLabel(chapter, UNCLASSIFIED_TOPIC),
        chapterDetail: String(classification.chapterDetail || "").trim(),
        category: typeof category === "string" ? category.trim() : "",
        categoryDetail: category === OTHER_TERM ? String(classification.categoryDetail || "").trim() : "",
        subject: subjectKey || DEFAULT_SUBJECT,
        imageIds,
        dateAdded: todayISO(),
        updatedAt,
        nextReview: addDays(todayISO(), 1),
        easiness: 2.5,
        repetition: 0,
        interval: 0,
        status: "active",
        reviewCount: 0,
        ...(typeof metadata?.notebookId === "string" ? { notebookId: metadata.notebookId } : {}),
        ...(Object.hasOwn(metadata, "sectionId") ? { sectionId: metadata.sectionId as string | null } : {}),
        source: metadata?.source === "batch_check"
          ? "batch_check"
          : metadata?.source === "generated_practice"
            ? "generated_practice"
            : "manual",
        ...(historySessionId ? { historySessionId } : {}),
        ...(normalizeWrongBookTitle(metadata?.title)
          ? { title: normalizeWrongBookTitle(metadata.title) }
          : {}),
        ...(String(metadata?.generatedQuestionId || "").trim()
          ? { generatedQuestionId: String(metadata.generatedQuestionId).trim() }
          : {}),
        ...(String(metadata?.generatedFromJobId || "").trim()
          ? { generatedFromJobId: String(metadata.generatedFromJobId).trim() }
          : {}),
        ...(String(metadata?.generatedSourceId || "").trim()
          ? { generatedSourceId: String(metadata.generatedSourceId).trim() }
          : {}),
        ...(diagramForbid ? { diagramForbid } : {}),
        ...(persistedStuckPoint ? { stuckPoint: persistedStuckPoint } : {}),
        ...(typeof metadata.takeaway === "string" ? { takeaway: metadata.takeaway } : {}),
        ...(metadata.explainProcess ? { explainProcess: metadata.explainProcess } : {}),
        ...(typeof metadata.explainHistorySessionId === "string" ? { explainHistorySessionId: metadata.explainHistorySessionId } : {}),
      };
      const saved = entry;
      if (!persist((current) => [saved, ...current])) {
        throw new LocalStudyStorageError(wrongBookCopy.saveStorageFailed, "storage_write_failed");
      }
    } catch (error) {
      await deleteWrongBookImages(historyOwnerId, imageIds).catch(() => {});
      throw error;
    }
    if (linkActiveSession) {
      await solve.linkActiveSessionToEntry(entryId, imageIds, subjectKey);
    }
    await refreshLocalStudyData();
    if (pickerChoice) notebookPicker.markSaved(pickerChoice);
    return entry.id;
  };

  const addManualWrongBookEntry = async (
    problem: string,
    chapter: string,
    category: string,
    subjectKey: string,
    files: Array<File | { blob: Blob; [key: string]: unknown }> = [],
    placement: { notebookId?: string; sectionId?: string | null } = {},
  ) => {
    const imageInputs = Array.isArray(files) ? files : [];
    if (imageInputs.length > 0 && !localWrongBookImagesEnabled) {
      throw new Error(notebooksCopy.appMessages.featureLocked);
    }
    if (imageInputs.length > 4) throw new Error(wrongBookCopy.tooManyImages(4));
    // 入参可能是已压缩好的 {blob} 对象，也可能是待压缩的 File；按能否直接取 blob 分流
    const compressedImages = imageInputs.filter(
      (image) => Boolean((image as { blob?: Blob }).blob),
    ) as Array<{ blob: Blob; [key: string]: unknown }>;
    const imageFiles = imageInputs.filter(
      (image): image is File => typeof Blob !== "undefined" && image instanceof Blob,
    );
    const { images, errors } = await readImagesAsCompressedBase64(imageFiles);
    if (errors.length) throw new Error(errors[0]);
    return addEntry(problem, chapter, category, subjectKey, [...compressedImages, ...images], false, {}, placement);
  };

  // WrongBookRouteActions.addGeneratedQuestion 的入参签名为 unknown，
  // 这里按名解构；payload 为 null/undefined 时原本就会因解构抛错，保持不变。
  const addGeneratedPracticeQuestion = async (payload: unknown) => {
    const { question, job } = payload as { question?: PracticeQuestion; job?: PracticeJob };
    const generatedQuestionId = String(question?.generatedId || `${job?.id || ""}:0`).trim();
    const existing = entries.find((entry) => entry.generatedQuestionId === generatedQuestionId);
    if (existing) return { entryId: existing.id, already: true };
    const sourceConcept = String(question?.sourceConcept || question?.focus || "").trim();
    const entryId = await addEntry(
      String(question?.stem || question?.question || "").trim(),
      OTHER_TERM,
      OTHER_TERM,
      subject,
      [],
      false,
      {
        chapterDetail: sourceConcept || wrongBookCopy.practiceDetail,
        categoryDetail: wrongBookCopy.practiceDetail,
      },
      {
        source: "generated_practice",
        generatedQuestionId,
        generatedFromJobId: job?.id,
        generatedSourceId: question?.sourceId,
        diagramForbid: practiceForbidLabels(question?.answer),
      },
    );
    return { entryId, already: false };
  };

  const saveExplainMissedPoint = async (missedPoint: string) => {
    const problem = explain.problem.trim() || (explain.images.length ? wrongBookCopy.imageQuestion : wrongBookCopy.untitledQuestion);
    const detail = String(missedPoint || "").trim();
    return addEntry(
      wrongBookCopy.missedPointProblem(problem, detail),
      UNCLASSIFIED_TOPIC,
      MISSED_APPROACH_REASON,
      subject,
      localWrongBookImagesEnabled ? explain.images : [],
      false,
      {},
      { stuckPoint: studentStuckPoint(detail) },
    );
  };

  const saveExplainToBook = async () => {
    if (!explain.feedback || !explain.text) return null;
    const takeaway = parseExplainFeedback(explain.feedback).takeaway;
    const snapshot = {
      ...(takeaway ? { takeaway } : {}),
      explainHistorySessionId: explain.sessionId || "",
      explainProcess: { problem: explain.problem, original: explain.text, feedback: explain.feedback, revisions: normalizeExplainRevisions(explain.revisionHistory), messages: (explain.messages || []).map(item => ({ role: item.role, text: String(item.displayText || "") })) },
    };
    const existingId = explain.bookEntryId || explain.context?.bookEntryId;
    if (existingId) {
      const existing = entries.find(item => item.id === existingId);
      if (!existing) throw new Error(paperExplainCopy.saveFailed);
      if (!persist(entries.map(item => item.id === existingId ? { ...item, ...snapshot, updatedAt: new Date().toISOString() } : item))) throw new Error(paperExplainCopy.saveFailed);
      await refreshLocalStudyData();
      return existingId;
    }
    const savedId = await addEntry(explain.problem.trim() || (explain.images.length ? wrongBookCopy.imageQuestion : wrongBookCopy.untitledQuestion), UNCLASSIFIED_TOPIC, UNFILLED_REASON, subject,
      localWrongBookImagesEnabled ? explain.images : [], false, {}, snapshot);
    if (savedId) explain.markBookSaved?.(savedId);
    return savedId;
  };

  const saveClassification = (id: string, updates: Record<string, unknown>) => {
    const entry = entries.find((item) => item.id === id);
    const updatedAt = new Date().toISOString();
    const nextUpdates = {
      ...(Object.hasOwn(updates, "chapter") ? {
        chapter: cleanLabel(updates.chapter, UNCLASSIFIED_TOPIC),
        chapterDetail: updates.chapter === OTHER_TERM ? String(updates.chapterDetail || "").trim() : "",
      } : {}),
      category: typeof updates.category === "string" ? updates.category.trim() : "",
      categoryDetail: updates.category === OTHER_TERM ? String(updates.categoryDetail || "").trim() : "",
      ...(Object.hasOwn(updates, "sectionId") ? { sectionId: typeof updates.sectionId === "string" && updates.sectionId ? updates.sectionId : null } : {}),
      updatedAt,
    };
    persist(entries.map((item) => (item.id === id ? { ...item, ...nextUpdates } : item)));
    if ("chapter" in nextUpdates && nextUpdates.chapter === OTHER_TERM && nextUpdates.chapterDetail) {
      rememberCustomChapter(entry?.subject || subject, nextUpdates.chapterDetail);
    }
    setClassificationEditorEntryId(null);
    // 刚在做题页保存的那道题，分类改完给一句确认；改别的题不打扰做题页。
    if (id === solve.lastSavedEntryId) {
      solve.setSavedMsg(notebooksCopy.appMessages.classificationSaved);
    }
  };

  const saveEntryStuckPoint = (id: string, text: string) => {
    const point = studentStuckPoint(String(text || ""));
    if (!point) throw new Error(paperUiCopy.requirePoint);
    const updatedAt = new Date().toISOString();
    if (!persist(entries.map((item) => item.id === id
      ? { ...item, stuckPoint: point, updatedAt }
      : item))) {
      throw new Error(paperUiCopy.storagePoint);
    }
  };

  const confirmEntryStuckPoint = (id: string) => {
    const entry = entries.find((item) => item.id === id);
    const point = confirmAiStuckPoint(entry?.stuckPoint);
    if (!point) return;
    persist(entries.map((item) => item.id === id
      ? { ...item, stuckPoint: point, updatedAt: new Date().toISOString() }
      : item));
  };

  const clearEntryStuckPoint = (id: string) => {
    persist(entries.map((item) => item.id === id
      ? { ...item, stuckPoint: clearStuckPoint(), updatedAt: new Date().toISOString() }
      : item));
  };

  const saveWrongBookContent = async (
    id: string,
    changes: { problem?: string; retainedImageIds?: string[]; newFiles?: File[] },
  ) => {
    const entry = entries.find((item) => item.id === id);
    if (!entry) throw new Error(wrongBookCopy.entryNotFound);
    const problem = String(changes?.problem || "").trim();
    if (!problem) throw new Error(wrongBookCopy.problemEmpty);

    const originalImageIds = entryImageIds(entry);
    const canChangeImages = localWrongBookImagesEnabled;
    const retainedImageIds = canChangeImages
      ? [...new Set((changes?.retainedImageIds || []).filter((imageId) => originalImageIds.includes(imageId)))]
      : originalImageIds;
    const newFiles = canChangeImages ? (changes?.newFiles || []) : [];
    if (canChangeImages && retainedImageIds.length + newFiles.length > 4) {
      throw new Error(wrongBookCopy.tooManyImages(4));
    }

    const { images: compressedImages, errors } = await readImagesAsCompressedBase64(newFiles);
    if (errors.length) throw new Error(errors[0]);
    const images = selectWrongBookImagesForPersistence(compressedImages, canChangeImages);
    const createdAt = Date.now();
    const newImageIds = images.map((_image, index) => `image-${entry.id}-${createdAt}-${index}`);
    // try 里赋值；catch 分支会重新抛出，所以走到后面时一定已经赋过值。
    let prepared!: ReturnType<typeof prepareWrongBookContentEdit>;
    try {
      await saveWrongBookImages({
        ownerId: historyOwnerId,
        images: images.map((image, index) => ({
          id: newImageIds[index],
          blob: image.blob,
        })),
      });
      prepared = prepareWrongBookContentEdit({
        entry,
        problem,
        retainedImageIds,
        newImageIds,
        canEditImages: canChangeImages,
      });
      const updatedAt = new Date().toISOString();
      const next = (current: typeof entries) => current.map((item) => item.id === id
        ? {
            ...item,
            problem: prepared.problem,
            imageId: null,
            imageIds: prepared.imageIds,
            cloudImageMissing: prepared.imageChanged ? false : item.cloudImageMissing,
            updatedAt,
            ...(item.diagramForbid !== undefined && (
              prepared.problem !== String(item.problem || "").trim() || prepared.imageChanged
            ) ? { diagramForbid: [] } : {}),
            ...(prepared.problem !== item.problem
              ? (() => {
                  const nextStuckPoint = invalidateStuckPointForContentEdit(item.stuckPoint, true);
                  return nextStuckPoint ? { stuckPoint: nextStuckPoint } : { stuckPoint: null };
                })()
              : {}),
          }
        : item);
      if (!persist(next)) {
        throw new Error(wrongBookCopy.editStorageFailed);
      }
    } catch (error) {
      await deleteWrongBookImages(historyOwnerId, newImageIds).catch(() => {});
      throw error;
    }

    let cloudDeleted = true;
    if (prepared.imageChanged && accessToken) {
      try {
        cloudDeleted = await deleteWrongBookCloudEntry(user!.id, entry.id, {
          accessToken,
          getSession: refreshSession,
          onAuthFailure: clearSession,
        });
      } catch {
        cloudDeleted = false;
      }
    }
    let localImagesDeleted = true;
    try {
      await deleteWrongBookImages(historyOwnerId, prepared.removedImageIds);
      await refreshLocalStudyData();
    } catch {
      localImagesDeleted = false;
    }
    setContentEditorEntryId(null);
    setLocalStorageError(
      !localImagesDeleted
        ? wrongBookCopy.editLocalImagesPending
        : cloudDeleted
          ? ""
          : wrongBookCopy.editCloudPending,
    );
  };

  const renameWrongBookEntry = (id: string, title: string) => {
    const entry = entries.find((item) => item.id === id);
    if (!entry) throw new Error(wrongBookCopy.entryNotFound);
    const nextTitle = normalizeWrongBookTitle(title);
    if (!nextTitle) throw new Error(uiCopy.nameEmpty);
    const updatedAt = new Date().toISOString();
    if (!persist(entries.map((item) => (
      item.id === id ? { ...item, title: nextTitle, updatedAt } : item
    )))) {
      throw new Error(wrongBookCopy.renameStorageFailed);
    }
  };

  return { rememberCustomChapter, addCustomChapter, addEntry, addManualWrongBookEntry, addGeneratedPracticeQuestion, saveExplainMissedPoint, saveExplainToBook, saveClassification, saveEntryStuckPoint, confirmEntryStuckPoint, clearEntryStuckPoint, saveWrongBookContent, renameWrongBookEntry };
}
