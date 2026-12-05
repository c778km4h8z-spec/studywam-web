/**
 * 统计代码里「写死的中文字符串」：字符串字面量、模板字符串、JSX 文字。注释不算。
 *
 * 用途：`test/i18n-cjk-ratchet.test.ts` 用它保证散落在代码里的中文只减不增——
 * 新文案必须进 `src/copy/`（中英两份），不能再直接写进组件或 hook。
 * 基线在 `test/fixtures/cjk-literal-baseline.json`，用 `npm run i18n:baseline` 更新。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "@babel/parser";

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 扫描范围：前端、共用逻辑、线上服务端。 */
export const SCAN_ROOTS = ["src", "shared", "cloudflare"] as const;

/** 本身就是双语文案所在处，不计数。 */
const COPY_HOMES = [/^src\/copy\//, /^shared\/copy\//, /^shared\/i18n\.ts$/];

/**
 * 整个文件豁免：AI 提示词（英文版单独编写，见计划 D3）和管理员页面（计划 D5 不做英文）。
 * 新增豁免必须写明理由；普通页面不能进这里。
 */
export const EXEMPT_FILES: Readonly<Record<string, string>> = {
  "src/explain/prompts.ts": "AI 提示词",
  "shared/explainFeedbackFormat.ts": "AI 提示词（讲题检查的反馈格式，原样从 src/explain/prompts.ts 和 src/solve/generalConversation.ts 迁来，F18 U5）",
  "cloudflare/api/studentPlan/explainTool.ts": "AI 提示词（老师的讲题检查技能发给模型的消息，格式照讲题页，F18 U5）",
  "cloudflare/compat/_lib/study-prompts.js": "AI 提示词",
  "cloudflare/compat/_lib/conversation-prompts.ts": "AI 提示词",
  "cloudflare/compat/_lib/notebook-study-prompts.ts": "F11 书本五种教学模式与数据边界提示词；中英分别编写，不是界面文案",
  "cloudflare/api/ai/study-request.js": "AI 提示词",
  "cloudflare/api/insights/insightPrompt.ts": "AI 提示词（学习分析助手，原样从 handlers/max-learning-insights.ts 迁来）",
  "cloudflare/compat/_lib/study-request.js": "AI 提示词",
  "cloudflare/api/memory/tools.ts": "AI 工具说明",
  "shared/appNote.ts": "AI 提示词（应用附注：随用户消息发给模型的流程与格式要求）",
  "shared/generatedSubject.ts": "模型输出协议（解析 HISTORY_SUBJECT_INSTRUCTION 要求的「科目：数学」行，五个学科名是与提示词逐字对应的解析键，不是界面文案）",
  "shared/replyLanguage.ts": "AI 提示词（英文界面时追加的回答语言要求）",
  "shared/socraticTutor.ts": "AI 提示词（Jane Street 苏格拉底导师 skill 的 MIT 许可改编）",
  "src/solve/firstTurnPrompt.ts": "AI 提示词（做题第一轮的应用附注）",
  "src/explain/contextPlanner.ts": "AI 提示词（讲题检查发给模型的上下文与协议）",
  "src/study/subjects.ts": "存储值（学科标签、错因、章节是写进数据的标识符）；显示走 displayTerm，英文由 test/i18n-terms.test.ts 强制补齐",
  "shared/accountDeletion.ts": "协议值（注销确认口令，服务端逐字比对；界面输入的确认语在 src/copy/restricted.ts）",
  "src/explain/comparison.ts": "AI 提示词（历史节点对照）",
  "src/explain/supplement.ts": "AI 提示词（补充讲解核对）",
  "shared/problemTranscript.ts": "AI 协议值（图片转录标记；5b 从 src/solve/prompts.ts 原样迁移）",
  "src/solve/generalConversation.ts": "AI 提示词（综合对话）",
  "src/ai/modelText.ts": "AI 协议文字（只发给模型的补充说明与内部占位符）",
  "src/payment/PaymentAdminPage.tsx": "管理员页面",
  "src/community/ModerationPanel.tsx": "管理员页面",
  "src/account/AdminZone.tsx": "管理员页面（「我的」页底部的管理员区）",
  "cloudflare/api/handlers/billing-admin.ts": "管理员接口",
};

function isSourceFile(name: string) {
  return /\.(tsx?|jsx?|mjs)$/.test(name) && !/\.test\.|\.d\.ts$/.test(name);
}

function listFiles(root: string, dir: string, out: string[]) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "dist") listFiles(root, path, out);
    } else if (isSourceFile(entry.name)) {
      out.push(path);
    }
  }
}

type Node = { type?: string; value?: unknown; quasis?: { value: { cooked?: string | null } }[]; [key: string]: unknown };
const SKIP_KEYS = new Set(["start", "end", "leadingComments", "trailingComments", "innerComments", "extra"]);

export type CjkLiteral = { line: number; kind: "string" | "template" | "jsx"; text: string };

/** 列出一个文件里每一处写死的中文（行号、种类、内容），迁移文案时逐条处理。 */
export function listCjkLiterals(source: string, fileName: string): CjkLiteral[] {
  const plugins: ("typescript" | "jsx")[] = ["typescript"];
  if (/\.(tsx|jsx)$/.test(fileName)) plugins.push("jsx");
  const ast = parse(source, { sourceType: "module", plugins, errorRecovery: true });
  const found: CjkLiteral[] = [];
  const visit = (node: Node | undefined) => {
    if (!node || typeof node.type !== "string") return;
    const line = (node.loc as { start?: { line: number } } | undefined)?.start?.line ?? 0;
    if ((node.type === "StringLiteral" || node.type === "JSXText") && typeof node.value === "string" && CJK.test(node.value)) {
      found.push({ line, kind: node.type === "JSXText" ? "jsx" : "string", text: node.value.trim() });
    } else if (node.type === "TemplateLiteral" && node.quasis?.some((q) => CJK.test(q.value.cooked || ""))) {
      found.push({ line, kind: "template", text: node.quasis.map((q) => q.value.cooked || "").join("${…}") });
    }
    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key) || key === "loc") continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach((item) => visit(item as Node));
      else if (value && typeof value === "object") visit(value as Node);
    }
  };
  visit(ast.program as unknown as Node);
  return found;
}

export function countCjkLiterals(source: string, fileName: string): number {
  const plugins: ("typescript" | "jsx")[] = ["typescript"];
  if (/\.(tsx|jsx)$/.test(fileName)) plugins.push("jsx");
  const ast = parse(source, { sourceType: "module", plugins, errorRecovery: true });
  let count = 0;
  const visit = (node: Node | undefined) => {
    if (!node || typeof node.type !== "string") return;
    if ((node.type === "StringLiteral" || node.type === "JSXText") && typeof node.value === "string" && CJK.test(node.value)) count += 1;
    else if (node.type === "TemplateLiteral" && node.quasis?.some((q) => CJK.test(q.value.cooked || ""))) count += 1;
    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key) || key === "loc") continue;
      const value = node[key];
      if (Array.isArray(value)) value.forEach((item) => visit(item as Node));
      else if (value && typeof value === "object") visit(value as Node);
    }
  };
  visit(ast.program as unknown as Node);
  return count;
}

/** 每个文件里 copy 模块以外的中文字符串数量（0 的文件不列出）。 */
export function scanCjkLiterals(repoRoot: string): Record<string, number> {
  const files: string[] = [];
  for (const root of SCAN_ROOTS) listFiles(repoRoot, root, files);
  const result: Record<string, number> = {};
  for (const file of files.sort()) {
    const path = relative(repoRoot, join(repoRoot, file)).split("\\").join("/");
    if (COPY_HOMES.some((pattern) => pattern.test(path)) || EXEMPT_FILES[path]) continue;
    const count = countCjkLiterals(readFileSync(join(repoRoot, path), "utf8"), path);
    if (count > 0) result[path] = count;
  }
  return result;
}
