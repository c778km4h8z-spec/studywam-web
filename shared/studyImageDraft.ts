/** Temporary transport references, never canonical conversation assets. */
export const STUDY_DRAFT_MAX_BYTES = 1_500_000;
export const STUDY_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const STUDY_DRAFT_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type StudyDraftSource = { type: "study_draft"; id: string; media_type: string; size: number; sha256: string };
export const studyDraftId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export function validStudyDraftSource(value: unknown): value is StudyDraftSource {
  const s = value as StudyDraftSource;
  return Boolean(s && s.type === "study_draft" && studyDraftId(s.id) && STUDY_DRAFT_TYPES.includes(s.media_type as typeof STUDY_DRAFT_TYPES[number])
    && Number.isSafeInteger(s.size) && s.size > 0 && s.size <= STUDY_DRAFT_MAX_BYTES && /^[a-f0-9]{64}$/.test(s.sha256)
    && Object.keys(s).every(key => ["type", "id", "media_type", "size", "sha256"].includes(key)));
}
