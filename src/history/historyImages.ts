import { getWrongBookImage, historyImageId, saveWrongBookImages, LocalStudyStorageError, type HistoryWriteTicket } from "../localStudyStorage.ts";
import { dataUrlToBlob } from "../studyBackup.ts";
import { readStoredImage } from "../images/imageCompression.ts";
import { buildHistoryMessageRecords as buildHistoryMessageRecordList, type HistoryMessageInput } from "./historyPersistence.ts";
import { restoreHistoryMessages as restoreHistoryMessageList, type StoredHistoryImage } from "./historyRestoration.ts";
import type { PersistableHistorySession } from "./runtimeTypes.ts";
import { normalizeDiagramForbidList } from "../../shared/practiceForbid.ts";
import { historyCopy } from "../copy/history.ts";

/** Read only the original question, so later answer attachments are never saved as the question. */
export async function historyQuestionImages(
  session: PersistableHistorySession,
  ownerId: string,
  fallbackImageIds: string[] = [],
): Promise<Array<{ blob: Blob }>> {
  if (!ownerId || (session.ownerId != null && session.ownerId !== ownerId)) {
    throw new LocalStudyStorageError(historyCopy.saveImageMissing, "history_image_missing");
  }
  const first = session.messages?.[0] as { imageIds?: unknown; imageId?: unknown; hadImage?: boolean; imageCount?: unknown } | undefined;
  const raw = Array.isArray(first?.imageIds) && first.imageIds.length ? first.imageIds
    : first?.imageId ? [first.imageId]
    : session.cloudCanonical ? [] : fallbackImageIds;
  const ids = [...new Set(raw.map(id => String(id || "").trim()).filter(Boolean))];
  const hasMessageImageMetadata = session.messages?.some(rawMessage => {
    const message = rawMessage as { hadImage?: boolean; imageIds?: unknown[]; imageId?: unknown; imageCount?: unknown } | undefined;
    return message?.hadImage || message?.imageIds?.length || message?.imageId || Number(message?.imageCount) > 0;
  });
  const expected = Math.max(Number(first?.imageCount) || 0, first?.hadImage ? 1 : 0,
    !hasMessageImageMetadata && session.hadImage ? 1 : 0);
  if (ids.length < expected) throw new LocalStudyStorageError(historyCopy.saveImageMissing, "history_image_missing");
  const images = await Promise.all(ids.map(async id => {
    const image = await getWrongBookImage(ownerId, id);
    if (!(image?.blob instanceof Blob)) {
      throw new LocalStudyStorageError(historyCopy.saveImageMissing, "history_image_missing");
    }
    return { blob: image.blob };
  }));
  return images;
}

export function makeLocalId(prefix: string) {
  const randomPart = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
  return `${prefix}${Date.now()}-${randomPart}`;
}

export async function restoreHistoryMessages(
  session: PersistableHistorySession,
  ownerId: string,
  fallbackImageIds: string[] = [],
) {
  return restoreHistoryMessageList(session as Parameters<typeof restoreHistoryMessageList>[0], {
    // getWrongBookImage 透传的是存储记录（blob 允许 null），恢复侧只按名读 blob。
    getImage: (imageId) => getWrongBookImage(ownerId, imageId) as Promise<StoredHistoryImage | null>,
    readImage: readStoredImage,
    fallbackImageIds,
  });
}

// 历史自身的图片引用优先；只有未迁移且缺图的旧历史可用错题图片兜底。
// P4 云端恢复的 canonical 对话不能用另一个版本的错题图片补位。
export function persistedImageStateFromSession(
  session: PersistableHistorySession | undefined | null,
  fallbackImageIds: string[] = [],
) {
  const persistedMessageImageIds: Record<string, string[]> = {};
  (session?.messages || []).forEach((rawMessage, index) => {
    const imageIds = (rawMessage as { imageIds?: string[] } | undefined)?.imageIds;
    if (imageIds?.length) {
      persistedMessageImageIds[index] = imageIds;
    }
  });
  if (!session?.cloudCanonical && !persistedMessageImageIds[0]?.length && fallbackImageIds.length > 0) {
    persistedMessageImageIds[0] = fallbackImageIds;
  }
  return { persistedMessageImageIds };
}

export function buildHistoryMessageRecords(
  session: PersistableHistorySession | undefined | null,
  messages: HistoryMessageInput[],
) {
  const records = buildHistoryMessageRecordList(messages, {
    persistedMessageImageIds: session?.persistedMessageImageIds as Record<string, unknown> | undefined,
    diagramForbid: normalizeDiagramForbidList(session?.diagramForbid) ?? undefined,
  });
  if (session && records.some((message) => message.hadImage)) session.hadImage = true;
  return records;
}

export async function persistHistoryMessageImages(
  session: PersistableHistorySession,
  messages: HistoryMessageInput[],
  ownerId: string,
  writeTicket?: HistoryWriteTicket,
) {
  const persistedMessageImageIds: Record<string, string[]> = {
    ...((session?.persistedMessageImageIds || {}) as Record<string, string[]>),
  };
  const imagesToSave: Array<{ id: string; blob: Blob }> = [];
  (Array.isArray(messages) ? messages : []).forEach((message, messageIndex) => {
    if (Array.isArray(persistedMessageImageIds[messageIndex]) && persistedMessageImageIds[messageIndex].length) return;
    const urls: string[] = Array.isArray(message?.imageDataUrls) ? message.imageDataUrls as string[] : [];
    const ids: string[] = [];
    urls.forEach((dataUrl, imageIndex) => {
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) return;
      const id = historyImageId(session.id, messageIndex, imageIndex);
      ids.push(id);
      imagesToSave.push({ id, blob: dataUrlToBlob(dataUrl) });
    });
    if (ids.length) persistedMessageImageIds[messageIndex] = ids;
  });
  if (imagesToSave.length) await saveWrongBookImages({ ownerId, images: imagesToSave, writeTicket });
  session.persistedMessageImageIds = persistedMessageImageIds;
}

