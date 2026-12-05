import type { SupabaseClient } from "@supabase/supabase-js";
import type { LearningReadSpec } from "../studyDomain/mcp.ts";
import { createNotebookStudyContextLoader } from "../notebookStudy/context.ts";
import { requireOwnedNotebook } from "../notebookStudy/settings.ts";
import { selectNotebookStudyStore } from "../studyDomain/notebooks.ts";
import { notebookPayload } from "../../../shared/notebooks.ts";
import { buildNotebookContext } from "../../../shared/notebookStudyContext.ts";
import type { Locale } from "../../../shared/i18n.ts";
import { recordObject } from "../../../shared/learningStateSummary.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import type { CloudflareEnv } from "../types.ts";
import { learnerDay } from "./insightTools.ts";
import type { ShelfExcerpt, ShelfExcerptLoader, ShelfNotebookVerifier } from "./shelfTools.ts";

/**
 * Adapters the shelf tools call (docs/TEACHER_TOOLS_PLAN.md B2). The excerpt is the text from the notebook-study
 * context loader, after that loader has checked the flag, access and ownership. Ownership for a mode change is
 * requireOwnedNotebook. Status lines are not emitted here: the study stream maps them by tool name.
 */

type RecordReader = { readPage(userId: string, spec: LearningReadSpec, signal?: AbortSignal): Promise<Record<string, unknown>[]> };
type Env = { NOTEBOOK_STUDY_ENABLED?: unknown } & Partial<Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">>;

const unavailable = (reason: "not_available" | "not_found", statusCode: number) =>
  Object.assign(new Error(reason), { reason, statusCode });

export type TeacherShelfBindings = {
  loadExcerpt: ShelfExcerptLoader;
  verifyNotebook: ShelfNotebookVerifier;
};

export function createTeacherShelf(input: {
  env: Env;
  client: SupabaseClient;
  userId: string;
  records: RecordReader;
  locale: Locale;
  timeZone: string;
  now: Date;
  /** All-free mode does not gate notebook study. The loader is told the account may read. */
  allFree: boolean;
}): TeacherShelfBindings {
  const { env, client, userId, records, locale, timeZone, now, allFree } = input;
  const loader = createNotebookStudyContextLoader({
    env,
    ...(allFree ? { access: async () => ({ writable: true }) } : {}),
  });

  const loadExcerpt: ShelfExcerptLoader = async (notebookId, sectionId) => {
    if (!notebookStudyEnabled(env)) throw unavailable("not_available", 403);
    const store = selectNotebookStudyStore(env, client);
    const row = await store.notebookRow(userId, notebookId);
    const book = row && !row.deleted_at ? notebookPayload(row.payload) : null;
    if (!book || book.id !== notebookId) throw unavailable("not_found", 404);
    const [mistakeRows, cardRows] = await Promise.all([
      records.readPage(userId, { types: ["mistake"], thin: false, notebookId, offset: 0, limit: 120 }),
      records.readPage(userId, { types: ["flashcard"], thin: false, notebookId, offset: 0, limit: 80 }),
    ]);
    const item = (list: Record<string, unknown>[]) => list.flatMap((entry) => {
      if (typeof entry.local_id !== "string") return [];
      return [{ ...recordObject(entry.payload), id: entry.local_id }];
    });
    const built = buildNotebookContext({
      notebook: book, entries: item(mistakeRows), cards: item(cardRows),
      today: learnerDay(now, timeZone), timeZone, locale, ...(sectionId ? { sectionId } : {}),
    });
    if (!built.l1.text.trim()) return null;
    const prompt = await loader({
      client, userId, locale,
      context: {
        notebookId, studyMode: "preview", l1: built.l1.text, ...(built.l2?.text ? { l2: built.l2.text } : {}),
      },
    });
    const text = prompt.text.trim();
    return text ? { text, title: book.name } satisfies ShelfExcerpt : null;
  };

  const verifyNotebook: ShelfNotebookVerifier = async (notebookId) => {
    try {
      await requireOwnedNotebook(selectNotebookStudyStore(env, client), userId, notebookId);
      return true;
    } catch (error) {
      const failure = error as { statusCode?: number; reason?: string };
      if (failure.statusCode === 404 || failure.reason === "notebook_not_found" || failure.reason === "not_found") return false;
      throw error;
    }
  };

  return { loadExcerpt, verifyNotebook };
}
