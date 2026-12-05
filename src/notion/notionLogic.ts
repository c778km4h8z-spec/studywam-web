import { NOTION_IMPORT_LIMITS } from "../../shared/notion.ts";
import { notionCopy } from "../copy/notion.ts";
import type { NotionImportCandidate, NotionImportSkips } from "../../shared/notionImport.ts";

/** Notion 卡片的纯逻辑：回调参数、页面与候选勾选、原生 App 判断。 */
export type NotionCallbackNotice = "connected" | "error";

/** 读出 `?notion=connected|error`，并给出去掉该参数后的查询串（其余参数保留）。无该参数时原样返回。 */
export function consumeNotionParam(search: string): { notice: NotionCallbackNotice | null; cleanSearch: string } {
  const params = new URLSearchParams(search);
  const value = params.get("notion");
  if (value === null) return { notice: null, cleanSearch: search };
  params.delete("notion");
  const rest = params.toString();
  return { notice: value === "connected" || value === "error" ? value : null, cleanSearch: rest ? `?${rest}` : "" };
}

/** 授权完成后回到当前页用的站内路径：不带 notion 参数。 */
export function notionReturnTo(pathname: string, search: string): string {
  const path = `${pathname}${consumeNotionParam(search).cleanSearch}`;
  return path.startsWith("/") && !path.startsWith("//") ? path : "/me";
}

/** Capacitor 安卓壳里为 true；普通网页为 false。 */
export function isNativeApp(globalObject: unknown = typeof window === "undefined" ? undefined : window): boolean {
  const capacitor = (globalObject as { Capacitor?: { isNativePlatform?: () => boolean } } | undefined)?.Capacitor;
  try { return Boolean(capacitor?.isNativePlatform?.()); } catch { return false; }
}

/** 勾选页面：最多 max 页，满了再点新的无效，点已选的取消。 */
export function togglePage(selected: readonly string[], id: string, max: number = NOTION_IMPORT_LIMITS.maxPages): string[] {
  if (selected.includes(id)) return selected.filter((value) => value !== id);
  return selected.length >= max ? [...selected] : [...selected, id];
}

/** 预览出来后默认全部勾选。 */
export const allCandidateIds = (candidates: readonly NotionImportCandidate[]): string[] => candidates.map((candidate) => candidate.id);

export function toggleCandidate(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id];
}

/** 按预览顺序取出被勾选的候选，原样回传（服务端要求与预览逐字相同）。 */
export function selectedCandidates(candidates: readonly NotionImportCandidate[], selected: readonly string[]): NotionImportCandidate[] {
  const chosen = new Set(selected);
  return candidates.filter((candidate) => chosen.has(candidate.id));
}

/** 跳过原因的明细句子：只列出数量大于 0 的原因。 */
export function skipDetail(skipped: NotionImportSkips): string {
  const parts: string[] = [];
  for (const key of ["duplicate", "notLearning", "overLimit", "personal", "disabled"] as const) {
    if (skipped[key] > 0) parts.push(notionCopy.import.skipReasons[key](skipped[key]));
  }
  return parts.join(", ");
}
