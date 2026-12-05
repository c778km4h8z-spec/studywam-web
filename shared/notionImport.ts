/** F22 N4：从 Notion 导入的候选条目类型与限制（docs/NOTION_MCP_PLAN.md D-4）。前后端共用，纯逻辑。 */

export const NOTION_IMPORT_CANDIDATE_LIMITS = Object.freeze({ memories: 60, exams: 10, tasks: 20, search: 10, previewTtlMs: 10 * 60_000 });

export type NotionImportMemory = { id: string; type: "memory"; kind: string; subject: string | null; content: string };
export type NotionImportExam = { id: string; type: "exam"; title: string; subject: string | null; examDate: string; scope: string | null };
export type NotionImportTask = { id: string; type: "task"; title: string; subject: string | null; dueDate: string };
export type NotionImportCandidate = NotionImportMemory | NotionImportExam | NotionImportTask;

export type NotionImportSkips = { duplicate: number; notLearning: number; overLimit: number; personal: number; disabled: number };
export const emptyNotionImportSkips = (): NotionImportSkips => ({ duplicate: 0, notLearning: 0, overLimit: 0, personal: 0, disabled: 0 });
export const notionImportSkipTotal = (skips: NotionImportSkips) => skips.duplicate + skips.notLearning + skips.overLimit + skips.personal + skips.disabled;

export type NotionImportSearchHit = { title: string; id: string; lastEdited?: string };

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max: number): string | null => (typeof value === "string" && value.length <= max ? value : null);
const nullableText = (value: unknown, max: number): string | null | undefined => {
  if (value === null || value === undefined) return null;
  return text(value, max) ?? undefined;
};

/**
 * 严格读取客户端回传的候选：只保留已知字段，类型不对返回 null（不改写、不补默认值）。
 * 内容是否合规由写入时的校验负责；这里只保证形状，并且把字段固定成可签名的规范形式。
 */
export function readNotionImportCandidate(value: unknown): NotionImportCandidate | null {
  if (!isRecord(value)) return null;
  const id = text(value.id, 40);
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  const subject = nullableText(value.subject, 40);
  if (subject === undefined) return null;
  if (value.type === "memory") {
    const kind = text(value.kind, 40);
    const content = text(value.content, 1_000);
    return kind && content ? { id, type: "memory", kind, subject, content } : null;
  }
  if (value.type === "exam") {
    const title = text(value.title, 400);
    const examDate = text(value.examDate, 20);
    const scope = nullableText(value.scope, 1_000);
    return title && examDate && scope !== undefined ? { id, type: "exam", title, subject, examDate, scope } : null;
  }
  if (value.type === "task") {
    const title = text(value.title, 400);
    const dueDate = text(value.dueDate, 20);
    return title && dueDate ? { id, type: "task", title, subject, dueDate } : null;
  }
  return null;
}
