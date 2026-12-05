import type { SupabaseClient } from "@supabase/supabase-js";
import type { CloudflareEnv, D1DatabaseLike } from "../types.ts";
import { NOTION_ERROR_CODES, notionPageUrl } from "../../../shared/notion.ts";
import { buildNotionExportMarkdown, notionExportTitle, NOTION_EXPORT_MAX_WRONG_QUESTIONS, type NotionExportInput } from "../../../shared/notionExport.ts";
import type { Locale } from "../../../shared/i18n.ts";
import { LearningStateService } from "../mcp/learningState.ts";
import { learningMemoryEnabled } from "../memory/service.ts";
import { selectMemoryStore } from "../memory/storeSelection.ts";
import { createStudentPlanStore, studentPlanEnabled, type StudentPlanStore } from "../studentPlan/store.ts";
import { selectMcpLearningStore } from "../studyDomain/mcp.ts";
import { NotionError } from "./errors.ts";
import type { NotionMcp } from "./client.ts";
import type { NotionStore } from "./store.ts";
import { claimNotionExport, recoveryNeeded } from "./operationStore.ts";

/**
 * 导出到 Notion（docs/NOTION_MCP_PLAN.md N2，决定 D-3）：生成一页「StudyWAM 学习进度」。
 * 有 export_page_id 就替换整页内容；页面不存在（被学生删掉）就重建并更新存储的 ID；新建时不传 parent，即学生的私有页。
 */

// ---------- Notion MCP 工具参数 ----------
// 注意：下面两个函数里的参数形状来自 Notion 官方 MCP 文档（notion-create-pages / notion-update-page），
// **没有联网验证**。上线前必须用真实账号核对：参数名、replace_content 命令名、allow_deleting_content 是否被接受、
// 以及创建结果文本里页面 ID / 网址的位置（见 parseCreatedPageId）。

/** notion-create-pages：不传 parent 即为私有页；content 是 Notion 风格 Markdown。 */
export function createPageArguments(title: string, markdown: string): Record<string, unknown> {
  return { pages: [{ properties: { title }, content: markdown }] };
}

/** notion-update-page：replace_content 用 new_str 替换整页；allow_deleting_content 允许覆盖学生在页面上加过的内容。 */
export function updatePageArguments(pageId: string, markdown: string): Record<string, unknown> {
  return { page_id: pageId, command: "replace_content", new_str: markdown, allow_deleting_content: true };
}

const PAGE_ID_IN_URL = /notion\.so\/(?:[^\s"'<>)\]?#]*-)?([0-9a-f]{32})\b/i;
const PAGE_ID_UUID = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i;
const PAGE_ID_BARE = /"id"\s*:\s*"([0-9a-f]{32})"/i;

/** 从创建结果的文本里找页面 ID：先找 notion.so 网址，再找带连字符的 UUID，最后找 JSON 里的 32 位 id。 */
export function parseCreatedPageId(text: string): string | null {
  const match = PAGE_ID_IN_URL.exec(text) ?? PAGE_ID_UUID.exec(text) ?? PAGE_ID_BARE.exec(text);
  return match ? match[1]!.toLowerCase() : null;
}

/** 更新失败是因为页面已不存在（被删除、移入回收站、无权访问）？其它失败（超时、授权）不能当作「页面丢失」去重建。 */
export function isPageMissing(error: unknown): boolean {
  return error instanceof NotionError && error.code === NOTION_ERROR_CODES.toolFailed
    && /not[ _-]?found|404|object_not_found|could not find|does not exist|doesn't exist|no such page|archived|in the trash|deleted/i.test(error.message);
}

export interface NotionExportResult { pageId: string; pageUrl: string; created: boolean }

export async function runNotionExport(options: {
  mcp: Pick<NotionMcp, "createPage" | "updatePage">;
  store: Pick<NotionStore, "getSummary" | "setExportPage">;
  userId: string;
  input: NotionExportInput;
  locale: Locale;
  db: D1DatabaseLike;
  now?: number;
}): Promise<NotionExportResult> {
  const { mcp, store, userId, input, locale, db } = options;
  const lease = await claimNotionExport(db, userId, options.now);
  let creating = false;
  try {
    const markdown = buildNotionExportMarkdown(input, locale);
    const summary = await store.getSummary(userId);
    const existing = summary?.exportPageId ?? null;
    if (existing) {
      try {
        await mcp.updatePage(updatePageArguments(existing, markdown), { beforeCall: lease.assertCurrent });
        await lease.release();
        return { pageId: existing, pageUrl: notionPageUrl(existing), created: false };
      } catch (error) { if (!isPageMissing(error)) throw error; }
    }
    await lease.creating();
    creating = true;
    const result = await mcp.createPage(createPageArguments(notionExportTitle(locale), markdown), { beforeCall: lease.assertCurrent });
    const pageId = parseCreatedPageId(result);
    if (!pageId) throw recoveryNeeded();
    await lease.rememberPage(pageId);
    creating = false;
    return { pageId, pageUrl: notionPageUrl(pageId), created: true };
  } catch (error) {
    // A timeout, a malformed reply, or a lost response can all happen after Notion created a page.
    // Keep that uncertainty durable instead of creating another page on the next click.
    if (creating) { await lease.uncertain().catch(() => {}); throw recoveryNeeded(); }
    await lease.release().catch(() => {});
    throw error;
  }
}

/** Student-driven recovery. Verify access to an existing page before binding it; missing-page confirmation never calls create. */
export async function recoverNotionExport({ db, userId, mcp, pageId, confirmMissing, now }: {
  db: D1DatabaseLike; userId: string; mcp: Pick<NotionMcp,"fetchPage">; pageId?: unknown; confirmMissing?: unknown; now?: number;
}): Promise<{ pageUrl?: string }> {
  const raw = typeof pageId === "string" ? pageId.trim() : "";
  const normalized = /^[0-9a-f]{32}$/i.test(raw) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)
    ? raw : /^https:\/\/(?:www\.)?notion\.so\//i.test(raw) ? parseCreatedPageId(raw) : null;
  if ((!normalized && confirmMissing !== true) || normalized && confirmMissing === true) throw new NotionError(NOTION_ERROR_CODES.invalidState);
  const lease = await claimNotionExport(db,userId,now,true);
  try {
    if (normalized) await mcp.fetchPage(normalized, { maxChars: 1, beforeCall: lease.assertCurrent });
    await lease.rememberPage(normalized);
    return normalized ? { pageUrl: notionPageUrl(normalized) } : {};
  } catch (error) { await lease.uncertain().catch(() => {}); throw error; }
}

// ---------- 读取要导出的数据（复用已有读取函数，不新写 SQL） ----------

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const rows = (value: unknown): Array<Record<string, unknown>> =>
  Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)) : [];

function countsOf(value: unknown) {
  const source = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    wrongQuestions: num(source.wrongQuestions), flashcards: num(source.flashcards),
    dueReviews: num(source.dueReviews), unresolvedStuckPoints: num(source.unresolvedStuckPoints),
  };
}

export function validTimeZone(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 80) return "UTC";
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }); return value; } catch { return "UTC"; }
}

export async function collectNotionExportInput(options: {
  env: CloudflareEnv;
  client: SupabaseClient;
  userId: string;
  timeZone: string;
  now?: () => Date;
  planStore?: Pick<StudentPlanStore, "getPlan">;
  learning?: { call(name: "get_learning_overview" | "list_wrong_questions" | "list_due_reviews" | "list_memories", raw: unknown): Promise<Record<string, unknown>> };
}): Promise<NotionExportInput> {
  const { env, client, userId, timeZone } = options;
  const now = options.now ?? (() => new Date());
  const learning = options.learning
    ?? new LearningStateService(client, userId, now, selectMemoryStore(env, client), selectMcpLearningStore(env, client));
  const planStore = options.planStore ?? (studentPlanEnabled(env) ? createStudentPlanStore(env.STUDY_DB!, { now }) : null);
  const memoriesOn = learningMemoryEnabled(env, userId);

  const [overview, wrong, due, memory, plan] = await Promise.all([
    learning.call("get_learning_overview", { timeZone }),
    learning.call("list_wrong_questions", { limit: NOTION_EXPORT_MAX_WRONG_QUESTIONS }),
    learning.call("list_due_reviews", { limit: 50, timeZone }),
    memoriesOn ? learning.call("list_memories", { limit: 50 }) : Promise.resolve({ items: [] }),
    planStore ? planStore.getPlan(userId, now()) : Promise.resolve({ profile: null, exams: [], tasks: [] }),
  ]);

  return {
    generatedAt: now().toISOString(),
    timeZone,
    counts: countsOf(overview.totals),
    subjects: rows(overview.subjects).map(row => ({ subject: text(row.subject), ...countsOf(row) })).filter(row => row.subject),
    exams: plan.exams.filter(exam => exam.status === "upcoming").map(exam => ({ title: exam.title, subject: exam.subject, examDate: exam.examDate, scope: exam.scope })),
    tasks: plan.tasks.filter(task => task.status === "open").map(task => ({ title: task.title, subject: task.subject, dueDate: task.dueDate })),
    dueReviews: rows(due.items).map(row => ({
      kind: row.kind === "flashcard" ? "flashcard" as const : "mistake" as const,
      title: text(row.title), subject: text(row.subject) || null, nextReview: text(row.nextReview) || null,
    })),
    wrongQuestions: rows(wrong.items).map(row => {
      const stuck = row.stuckPoint && typeof row.stuckPoint === "object" ? text((row.stuckPoint as Record<string, unknown>).text) : "";
      return { title: text(row.title), subject: text(row.subject) || null, mastered: row.status === "mastered", stuckPoint: stuck || null };
    }),
    memories: rows(memory.items).map(row => ({ kind: text(row.kind), subject: text(row.subject) || null, content: text(row.content) })),
  };
}
