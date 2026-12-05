import { validNotebookStudyId } from "./notebookStudy.ts";
import { NOTEBOOK_STUDY_LIMITS } from "./notebookStudyLimits.ts";

export const NOTEBOOK_MATERIAL_LIMITS = {
  maxPdfPages: NOTEBOOK_STUDY_LIMITS.maxPdfPages,
  maxFileBytes: NOTEBOOK_STUDY_LIMITS.maxFileBytes,
  maxMaterialsPerBook: NOTEBOOK_STUDY_LIMITS.maxMaterialsPerBook,
  maxAccountBytes: NOTEBOOK_STUDY_LIMITS.maxAccountBytes,
  maxPageTextChars: NOTEBOOK_STUDY_LIMITS.maxPageTextChars,
  maxPagesPayloadBytes: NOTEBOOK_STUDY_LIMITS.maxPagesPayloadBytes,
  maxScanImageBytes: NOTEBOOK_STUDY_LIMITS.maxScanImageBytes,
  retentionDays: NOTEBOOK_STUDY_LIMITS.materialRetentionDays,
} as const;

export const MATERIAL_KINDS = ["pdf", "image", "note"] as const;
export type MaterialKind = typeof MATERIAL_KINDS[number];
export type MaterialStatus = "pending" | "uploaded" | "extracting" | "ready" | "failed" | "deleting";
export type MaterialPage = { page: number; text: string; source: "text" | "scan"; status: "ready" | "pending" };
export type MaterialOutline = { title: string; fromPage: number; toPage: number };
export type MaterialPagesDocument = { version: 1; pages: MaterialPage[]; outline: MaterialOutline[]; outlineSource?: "pdf" | "manual" | "recognition"; revision?: string };
export type NotebookMaterial = {
  id: string; notebookId: string; sectionId: string | null; kind: MaterialKind; title: string;
  byteSize: number; pageCount: number; sha256: string; contentType: string; status: MaterialStatus;
  outline: MaterialOutline[]; textTokens: number; hasPages: boolean; pagesHash: string | null; createdAt: string; updatedAt: string;
};
export type MaterialQuota = { byteTotal: number; byteLimit: number; materialCount: number; materialLimit: number };
export type MaterialUpload = {
  notebookId: string; sectionId: string | null; kind: MaterialKind; title: string;
  byteSize: number; pageCount: number; sha256: string; contentType: string;
};

export const materialHashPattern = /^[a-f0-9]{64}$/;
export const materialIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function validMaterialId(value: unknown): value is string { return typeof value === "string" && materialIdPattern.test(value); }

export function validateMaterialUpload(value: unknown): MaterialUpload {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_material");
  const v = value as Record<string, unknown>;
  const kind = v.kind as MaterialKind;
  const expectedTypes = kind === "pdf" ? ["application/pdf"] : kind === "note" ? ["text/plain"] : ["image/jpeg", "image/png", "image/webp"];
  if (!MATERIAL_KINDS.includes(kind) || !validNotebookStudyId(v.notebookId)
    || (v.sectionId !== null && v.sectionId !== undefined && !validNotebookStudyId(v.sectionId))
    || typeof v.title !== "string" || !v.title.trim() || Array.from(v.title.trim()).length > 60
    || !Number.isSafeInteger(v.byteSize) || Number(v.byteSize) < 1 || Number(v.byteSize) > NOTEBOOK_MATERIAL_LIMITS.maxFileBytes
    || !Number.isSafeInteger(v.pageCount) || Number(v.pageCount) < 1 || Number(v.pageCount) > NOTEBOOK_MATERIAL_LIMITS.maxPdfPages
    || kind !== "pdf" && v.pageCount !== 1
    || typeof v.sha256 !== "string" || !materialHashPattern.test(v.sha256)
    || typeof v.contentType !== "string" || !expectedTypes.includes(v.contentType)) throw new Error("invalid_material");
  return { notebookId: v.notebookId, sectionId: typeof v.sectionId === "string" ? v.sectionId : null, kind,
    title: v.title.trim(), byteSize: Number(v.byteSize), pageCount: Number(v.pageCount), sha256: v.sha256, contentType: v.contentType };
}

export function validateMaterialPages(value: unknown, pageCount: number): MaterialPagesDocument {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_material_pages");
  const v = value as Record<string, unknown>;
  if (v.version !== undefined && v.version !== 1 || !Array.isArray(v.pages) || v.pages.length !== pageCount || !Array.isArray(v.outline) || v.outline.length > 100
    || v.outlineSource !== undefined && !["pdf", "manual", "recognition"].includes(String(v.outlineSource))) throw new Error("invalid_material_pages");
  const pages: MaterialPage[] = v.pages.map((raw, i) => {
    const p = raw as Record<string, unknown>;
    if (!p || p.page !== i + 1 || typeof p.text !== "string" || p.text.length > NOTEBOOK_MATERIAL_LIMITS.maxPageTextChars
      || !["text", "scan"].includes(String(p.source)) || !["ready", "pending"].includes(String(p.status))
      || p.status === "ready" && !p.text.trim() || p.source === "text" && p.status !== "ready") throw new Error("invalid_material_pages");
    return { page: i + 1, text: p.text, source: p.source as MaterialPage["source"], status: p.status as MaterialPage["status"] };
  });
  const outline: MaterialOutline[] = v.outline.map(raw => {
    const item = raw as Record<string, unknown>;
    if (!item || typeof item.title !== "string" || !item.title.trim() || item.title.length > 120
      || !Number.isSafeInteger(item.fromPage) || !Number.isSafeInteger(item.toPage)
      || Number(item.fromPage) < 1 || Number(item.toPage) < Number(item.fromPage) || Number(item.toPage) > pageCount) throw new Error("invalid_material_outline");
    return { title: item.title.trim(), fromPage: Number(item.fromPage), toPage: Number(item.toPage) };
  });
  return { version: 1, pages, outline, ...(v.outlineSource ? { outlineSource: v.outlineSource as MaterialPagesDocument["outlineSource"] } : {}) };
}

export function publicMaterial(row: Record<string, any>): NotebookMaterial {
  return { id: row.id, notebookId: row.notebook_id, sectionId: row.section_id || null, kind: row.kind,
    title: row.title, byteSize: Number(row.byte_size), pageCount: row.page_count, sha256: row.sha256,
    contentType: row.content_type, status: row.status, outline: row.outline || [], textTokens: row.text_tokens || 0, hasPages: Boolean(row.pages_key), pagesHash: row.pages_key?.split("/").at(-1) || null,
    createdAt: row.created_at, updatedAt: row.updated_at };
}
