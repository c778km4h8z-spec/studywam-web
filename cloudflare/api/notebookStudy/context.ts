import type { SupabaseClient } from "@supabase/supabase-js";
import type { Locale } from "../../../shared/i18n.ts";
import { notebookStudyEnabled } from "../../../shared/runtimeFlags.ts";
import { parseNotebookStudyContext, type NotebookStudyContextRequest } from "../../../shared/notebookStudyContext.ts";
import { estimateNotebookTextTokens } from "../../../shared/notebookStudyLimits.ts";
import { notebookStudyServerCopy } from "../../../shared/copy/notebookStudy.ts";
import { notebookStudyContextServerCopy } from "../../../shared/copy/notebookStudyContext.ts";
import {
  notebookStudyModePrompt, notebookStudyDataRule, notebookStudyBoundaryReminder,
} from "../../compat/_lib/notebook-study-prompts.ts";
import { reject } from "../feature-http.ts";
import {
  loadNotebookStudyAccess, requireOwnedNotebook, readNotebookStudySettings,
} from "./settings.ts";
import { selectNotebookStudyStore } from "../studyDomain/notebooks.ts";
import type { CloudflareEnv } from "../types.ts";

export type PromptNotebookStudy = {
  text: string;
  notebookId: string;
  studyMode: NotebookStudyContextRequest["studyMode"];
  tokens: { l1: number; l2: number; brief: number; total: number };
};
export type NotebookStudyContextLoader = (input: {
  client: SupabaseClient; userId: string; context: NotebookStudyContextRequest; locale: Locale;
}) => Promise<PromptNotebookStudy>;

type Dependencies = {
  env: { NOTEBOOK_STUDY_ENABLED?: unknown } & Partial<Pick<CloudflareEnv, "STUDY_RECORDS_STORE" | "STUDY_DB">>;
  access?: typeof loadNotebookStudyAccess;
  owned?: typeof requireOwnedNotebook;
  settings?: typeof readNotebookStudySettings;
  log?: (event: string, detail: Record<string, unknown>) => void;
};

/** Escape delimiters inside JSON so student fields cannot close the data boundary. */
function encodeData(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Read failures fail closed before reservation/provider; no ordinary-chat fallback. */
export function createNotebookStudyContextLoader({
  env, access = loadNotebookStudyAccess, owned = requireOwnedNotebook,
  settings = readNotebookStudySettings,
  log = (event, detail) => console.info(event, detail),
}: Dependencies): NotebookStudyContextLoader {
  return async ({ client, userId, context: raw, locale }) => {
    if (!notebookStudyEnabled(env)) reject(403, "notebook_study_disabled", notebookStudyServerCopy.disabled);
    const parsed = parseNotebookStudyContext(raw);
    if (!parsed.ok) reject(400, parsed.reason, parsed.reason === "notebook_context_too_large"
      ? notebookStudyContextServerCopy.tooLarge : notebookStudyContextServerCopy.invalid);
    const context = parsed.context;
    const entitlement = await access(client, userId);
    if (!entitlement.writable) reject(403, "notebook_study_locked", notebookStudyServerCopy.locked);
    const store = selectNotebookStudyStore(env, client);
    await owned(store, userId, context.notebookId);
    const saved = await settings(store, userId, context.notebookId);
    const brief = saved?.brief ?? "";
    const data = encodeData({ notebookId: context.notebookId, brief, l1: context.l1, ...(context.l2 ? { l2: context.l2 } : {}) });
    const text = [notebookStudyModePrompt(context.studyMode, locale), notebookStudyDataRule(locale),
      `<notebook-study-data>\n${data}\n</notebook-study-data>`, notebookStudyBoundaryReminder(locale)].join("\n\n");
    const tokens = { l1: estimateNotebookTextTokens(context.l1), l2: estimateNotebookTextTokens(context.l2 ?? ""),
      brief: estimateNotebookTextTokens(brief), total: estimateNotebookTextTokens(text) };
    log("notebook_study_context", { notebookId: context.notebookId, studyMode: context.studyMode, ...tokens });
    return { text, notebookId: context.notebookId, studyMode: context.studyMode, tokens };
  };
}
