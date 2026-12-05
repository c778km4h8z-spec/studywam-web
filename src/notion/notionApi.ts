import { actorBoundSession } from "../auth/actorBoundSession.ts";
import { fetchWithAuthRetry, type AuthSessionGetter } from "../auth/sessionRequest.ts";
import { notionCopy as copy } from "../copy/notion.ts";
import type { NotionStatus } from "../../shared/notion.ts";
import {
  emptyNotionImportSkips,
  readNotionImportCandidate,
  type NotionImportCandidate,
  type NotionImportSearchHit,
  type NotionImportSkips,
} from "../../shared/notionImport.ts";

/** Notion 接口的请求与响应解析（纯逻辑，不含界面）。 */
export type NotionRequestOptions = {
  ownerId: string;
  isCurrent: () => boolean;
  accessToken: string;
  getSession?: AuthSessionGetter;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
};

export class NotionApiError extends Error {
  status: number;
  reason: string;
  constructor(message: string, status: number, reason: string) {
    super(message);
    this.name = "NotionApiError";
    this.status = status;
    this.reason = reason;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const badResponse = () => new NotionApiError(copy.actionFailed, 0, "bad_response");

export function parseStatus(data: unknown): NotionStatus {
  if (!isRecord(data) || data.ok !== true) throw new NotionApiError(copy.statusFailed, 0, "bad_response");
  const status: NotionStatus = { enabled: data.enabled === true, connected: data.connected === true };
  if (str(data.workspaceName)) status.workspaceName = str(data.workspaceName);
  if (data.exportNeedsRecovery === true) Object.assign(status, { exportNeedsRecovery: true });
  if (data.needsReconnect === true) { status.needsReconnect = true; status.connected = false; }
  const exportPageUrl = safeHttpsUrl(data.exportPageUrl);
  if (exportPageUrl) status.exportPageUrl = exportPageUrl;
  return status;
}

/** 只接受 https 链接；其余一律丢弃，避免把奇怪的地址放进 href。 */
export function safeHttpsUrl(value: unknown): string {
  try {
    const url = new URL(str(value));
    return url.protocol === "https:" ? url.toString() : "";
  } catch { return ""; }
}

export function parseConnect(data: unknown): { url: string } {
  const url = isRecord(data) && data.ok === true ? safeHttpsUrl(data.url) : "";
  if (!url) throw badResponse();
  return { url };
}

export function parseExport(data: unknown): { pageUrl: string } {
  const pageUrl = isRecord(data) && data.ok === true ? safeHttpsUrl(data.pageUrl) : "";
  if (!pageUrl) throw badResponse();
  return { pageUrl };
}

export function parseSearch(data: unknown): NotionImportSearchHit[] {
  if (!isRecord(data) || data.ok !== true || !Array.isArray(data.results)) throw badResponse();
  const hits: NotionImportSearchHit[] = [];
  const seen = new Set<string>();
  for (const item of data.results) {
    if (!isRecord(item)) continue;
    const id = str(item.id).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    hits.push({ id, title: str(item.title).trim(), ...(str(item.lastEdited) ? { lastEdited: str(item.lastEdited) } : {}) });
  }
  return hits;
}

export type NotionImportPreview = {
  candidates: NotionImportCandidate[];
  skipped: NotionImportSkips;
  truncated: boolean;
  previewToken: string;
  /** 任意一类（记忆 / 学习计划）关着就为 true，界面提示「部分类型未开放」。 */
  featuresOff: boolean;
};

export function parseSkips(value: unknown): NotionImportSkips {
  const skips = emptyNotionImportSkips();
  if (!isRecord(value)) return skips;
  for (const key of Object.keys(skips) as (keyof NotionImportSkips)[]) skips[key] = count(value[key]);
  return skips;
}

export function parsePreview(data: unknown): NotionImportPreview {
  if (!isRecord(data) || data.ok !== true || !Array.isArray(data.candidates) || !str(data.previewToken)) throw badResponse();
  const candidates: NotionImportCandidate[] = [];
  for (const raw of data.candidates) {
    // 任何一条形状不对，整份预览作废，不显示半截结果。
    const candidate = readNotionImportCandidate(raw);
    if (!candidate) throw badResponse();
    candidates.push(candidate);
  }
  const ids = new Set(candidates.map((candidate) => candidate.id));
  if (ids.size !== candidates.length) throw badResponse();
  const features = isRecord(data.features) ? data.features : {};
  return {
    candidates,
    skipped: parseSkips(data.skipped),
    truncated: data.truncated === true,
    previewToken: str(data.previewToken),
    featuresOff: features.memories === false || features.plan === false,
  };
}

export type NotionImportResult = { imported: { memories: number; exams: number; tasks: number }; skipped: NotionImportSkips; skippedTotal: number };

export function parseApply(data: unknown): NotionImportResult {
  if (!isRecord(data) || data.ok !== true || !isRecord(data.imported)) throw badResponse();
  const skipped = parseSkips(data.skipped);
  return {
    imported: { memories: count(data.imported.memories), exams: count(data.imported.exams), tasks: count(data.imported.tasks) },
    skipped,
    skippedTotal: Object.values(skipped).reduce((sum, value) => sum + value, 0),
  };
}

/** Reject stale account/lifecycle work before sending and again before consuming its result. */
export function assertNotionRequestCurrent(options: NotionRequestOptions): void {
  options.signal?.throwIfAborted();
  if (!options.ownerId || !options.isCurrent()) throw new DOMException("Account changed", "AbortError");
}

async function notionRequest(path: string, method: "GET" | "POST", body: Record<string, unknown> | null, options: NotionRequestOptions): Promise<unknown> {
  assertNotionRequestCurrent(options);
  const timeout = AbortSignal.timeout(90_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetchWithAuthRetry(`/api/notion/${path}`, {
    accessToken: options.accessToken,
    getSession: actorBoundSession(options.ownerId, options.getSession, options.isCurrent, signal),
    fetchImpl: options.fetchImpl,
    signal,
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  signal.throwIfAborted();
  assertNotionRequestCurrent(options);
  let data: unknown;
  try { data = await response.json(); } catch {
    signal.throwIfAborted();
    assertNotionRequestCurrent(options);
    throw new NotionApiError(copy.actionFailed, response.status, "bad_response");
  }
  signal.throwIfAborted();
  assertNotionRequestCurrent(options);
  if (!response.ok) {
    const message = isRecord(data) && str(data.error) ? str(data.error) : copy.actionFailed;
    throw new NotionApiError(message, response.status, isRecord(data) ? str(data.reason) : "");
  }
  return data;
}

export const fetchNotionStatus = async (options: NotionRequestOptions) => parseStatus(await notionRequest("status", "GET", null, options));
export const startNotionConnect = async (returnTo: string, options: NotionRequestOptions) => parseConnect(await notionRequest("connect", "POST", { returnTo }, options));
export const disconnectNotion = async (options: NotionRequestOptions) => { await notionRequest("disconnect", "POST", {}, options); };
export const exportToNotion = async (timeZone: string, options: NotionRequestOptions) => parseExport(await notionRequest("export", "POST", { timeZone }, options));
export const searchNotionPages = async (query: string, options: NotionRequestOptions) => parseSearch(await notionRequest("import/search", "POST", { query }, options));
export const previewNotionImport = async (pageIds: string[], options: NotionRequestOptions) => parsePreview(await notionRequest("import/preview", "POST", { pageIds }, options));
export const applyNotionImport = async (previewToken: string, items: NotionImportCandidate[], options: NotionRequestOptions) =>
  parseApply(await notionRequest("import/apply", "POST", { previewToken, items }, options));

export const recoverNotionExport = async (input: { pageId?: string; confirmMissing?: true }, options: NotionRequestOptions): Promise<{ pageUrl?: string }> => {
  const data = await notionRequest("export/recover", "POST", input, options);
  if (!isRecord(data) || data.ok !== true) throw badResponse();
  return str(data.pageUrl) ? parseExport(data) : {};
};
