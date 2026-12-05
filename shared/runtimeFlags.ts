/** Prompts are opt-in; historical diagram rendering does not depend on this flag. */
export function diagramEnabled(env: Record<string, unknown>): boolean {
  return env.DIAGRAM_ENABLED === "true";
}

type SearchEnv = { WEB_SEARCH_ENABLED?: unknown; WEB_SEARCH_PROVIDER?: unknown; DEEPSEEK_API_KEY?: unknown; BRAVE_SEARCH_API_KEY?: unknown };
/** The credential of the selected search provider: DeepSeek (default) reuses the model key, Brave has its own. */
export function webSearchApiKey(env: SearchEnv): string {
  const raw = env.WEB_SEARCH_PROVIDER === undefined || env.WEB_SEARCH_PROVIDER === "deepseek" ? env.DEEPSEEK_API_KEY
    : env.WEB_SEARCH_PROVIDER === "brave" ? env.BRAVE_SEARCH_API_KEY : undefined;
  return typeof raw === "string" ? raw.trim() : "";
}
/** Search stays closed until both the explicit switch and the provider's credential exist. */
export function webSearchEnabled(env: SearchEnv): boolean {
  return env.WEB_SEARCH_ENABLED === "true" && Boolean(webSearchApiKey(env));
}

/** Browser presentation only. Missing values keep the existing review UI. */
export function reviewCardsEnabled(env: Record<string, unknown>): boolean {
  return env.VITE_REVIEW_CARDS_ENABLED === "true";
}

/** Build-time opt-in for the isolated, pre-recorded visitor experience. */
export function authDemoEnabled(env: Record<string, unknown>): boolean {
  return env.VITE_AUTH_DEMO_ENABLED === "true";
}

/** Browser-only, opt-in help/onboarding release. Missing or malformed is off. */
export function helpCenterEnabled(env: Record<string, unknown>): boolean {
  return env.VITE_HELP_CENTER_ENABLED === "true";
}

/** Independent from existing MCP reads/writes; no inferred opening. */
export function mcpWidgetsEnabled(env: { STUDY_MCP_WIDGETS_ENABLED?: string }): boolean {
  return env.STUDY_MCP_WIDGETS_ENABLED === 'true';
}

/** F11 is opt-in. An absent flag must not access its new database tables. */
export function notebookStudyEnabled(env: { NOTEBOOK_STUDY_ENABLED?: unknown }): boolean {
  return env.NOTEBOOK_STUDY_ENABLED === "true";
}

/** Selected reply quoting stays off unless the client build explicitly opts in. */
export function selectedReplyEnabled(env: Record<string, unknown>): boolean {
  return env.VITE_SELECTED_REPLY_ENABLED === "true";
}

export function localUnlimitedModeEnabled(
  env: Record<string, unknown>
): boolean {
  // Production access must always come from the product-mode/entitlement path.
  // `UNLIMITED_MODE` is a local development convenience and must never become
  // an accidental public bypass because an environment variable was copied.
  return env.UNLIMITED_MODE === "true" && env.CONTEXT === "dev";
}

/** F16 client surfaces are opt-in; absent and malformed flags stay off. */
export function studentPlanClientEnabled(env: Record<string, unknown>): boolean {
  return env.VITE_STUDENT_PLAN_ENABLED === "true";
}

/** D1-3 老师批改的作业纸与边讲边画：默认关；只有明确写 "true" 才开。 */
export function annotationMarksClientEnabled(env: Record<string, unknown>): boolean {
  return env.VITE_ANNOTATION_MARKS === "true";
}

/** F22 Notion 连接的前端入口：默认关；只有明确写 "true" 才开（服务端另有 NOTION_MCP_ENABLED）。 */
export function notionClientEnabled(env: Record<string, unknown>): boolean {
  return env.VITE_NOTION_MCP_ENABLED === "true";
}
