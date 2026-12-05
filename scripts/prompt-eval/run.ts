/**
 * 提示词测评：用线上同一套系统提示词、首轮拼装方式和 DeepSeek 调用，跑 scenarios.ts 里的固定对话，
 * 把完整对话、节点标记、记忆工具调用和用量写成 Markdown 与 JSON，供人工对比。
 *
 * 这是付费模型调用，每次运行都需要用户授权。
 *
 *   node --experimental-strip-types scripts/prompt-eval/run.ts --out <目录> [--root <代码目录>] [--only id1,id2] [--repeat N] [--first-turn-only] [--thinking] [--strip-markers] [--label 名称]
 *
 * --root 指向另一份代码（例如旧提交的 git worktree），用来和改动前对比；默认是当前仓库。
 * DEEPSEEK_API_KEY 从环境变量或仓库根目录的 .env 读取，不会写进输出。
 */
import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { SCENARIOS, type Scenario } from "./scenarios.ts";
import { diagramMetrics } from "./diagramMetrics.ts";

const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const repo = resolve(import.meta.dirname, "../..");
const root = resolve(option("root") || repo);
const outDir = resolve(option("out") || join(repo, "prompt-eval-output"));
const only = option("only")?.split(",").map((item) => item.trim()).filter(Boolean);
const thinking = args.includes("--thinking");
const label = option("label") || "run";
/** 和线上一致：历史里的 AI 回复开头保留当时的节点标记（src/solve/evaluationMarker.ts）。--strip-markers 模拟旧版本。 */
const keepMarkers = !args.includes("--strip-markers");
const repeat = Math.max(1, Number(option("repeat")) || 1);
/** 只跑每个场景的第一轮（便宜地大量重复首轮，例如统计空回复）。 */
const firstTurnOnly = args.includes("--first-turn-only");
const diagramsEnabled = args.includes("--diagrams");
const locale = option("locale") === "en" ? "en" : "zh";

function apiKey(): string {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY;
  const line = readFileSync(join(repo, ".env"), "utf8").split("\n").find((item) => item.startsWith("DEEPSEEK_API_KEY="));
  const value = line?.slice("DEEPSEEK_API_KEY=".length).trim().replace(/^["']|["']$/g, "");
  if (!value) throw new Error("缺少 DEEPSEEK_API_KEY");
  return value;
}

const load = async (path: string) => import(pathToFileURL(join(root, path)).href);
const optional = async (path: string) => (existsSync(join(root, path)) ? load(path) : null);

const prompts = await load("cloudflare/compat/_lib/study-prompts.js");
const provider = await load("cloudflare/api/ai/deepseek-billing.js");
const memoryTools = await load("cloudflare/api/memory/tools.ts");
const history = await load("src/history.ts");
const explainPrompts = await load("src/explain/prompts.ts");
const planner = await load("src/explain/contextPlanner.ts");
const chat = await load("src/solve/generalConversation.ts");
const firstTurn = await optional("src/solve/firstTurnPrompt.ts");
const appNote = await optional("shared/appNote.ts");

const LEGACY_GUIDANCE = "默认用提问引导我；如果我在上面的内容中明确要求直接讲解或完整答案，请按我的要求帮助理解。";

/** 按这份代码的客户端首轮格式拼装第一条学生消息。 */
function firstMessage(scenario: Scenario): string {
  if (scenario.mode === "explain") {
    return planner.buildExplainPrompt({
      problem: scenario.explain!.problem,
      explanation: scenario.explain!.explanation,
      feedbackInstruction: explainPrompts.explainFeedbackInstructionFor(scenario.subject),
      titleInstruction: history.HISTORY_TITLE_INSTRUCTION,
    }).text;
  }
  if (scenario.mode === "chat") return chat.generalConversationContent(scenario.turns[0], []);
  const note = firstTurn
    ? firstTurn.solveFirstTurnNote()
    : `${LEGACY_GUIDANCE}\n\n${history.HISTORY_TITLE_INSTRUCTION}`;
  return `题目：${scenario.turns[0]}\n\n${note}`;
}

/** 客户端存进对话的是去掉节点标记和标题行后的可见回答。 */
function visible(text: string): string {
  return text
    .replace(/<node-evaluation>[\s\S]*?<\/node-evaluation>/g, "")
    .replace(/\n*标题：[^\n]*\s*$/, "")
    .trim();
}

type Turn = { student: string; raw: string; toolCalls: unknown[]; usage: unknown; finishReason: string | null; ms: number };

async function runScenario(scenario: Scenario, key: string) {
  let system = prompts.getStudySystemPrompt(scenario.subject, scenario.mode, scenario.stage || null, { diagramsEnabled, locale });
  if (!system) throw new Error(`没有提示词：${scenario.subject}/${scenario.mode}`);
  if (scenario.memoryTools) system = `${system}\n\n${memoryTools.MEMORY_TOOL_RULES}`;
  const studentTurns = scenario.mode === "explain" ? [""] : firstTurnOnly ? scenario.turns.slice(0, 1) : scenario.turns;
  const messages: Array<{ role: string; content: string }> = [];
  const turns: Turn[] = [];
  for (const [index, said] of studentTurns.entries()) {
    const content = index === 0 ? firstMessage(scenario) : said;
    messages.push({ role: "user", content });
    const sent = appNote?.markLegacyAppInstructionsInMessages
      ? appNote.markLegacyAppInstructionsInMessages(messages)
      : messages;
    const calls: unknown[] = [];
    const options = { apiKey: key, thinkingEnabled: thinking, reasoningEffort: "high", maxTokens: 8_000, timeoutMs: 120_000 };
    const session = {
      definitions: memoryTools.MEMORY_TOOLS,
      execute: async (call: { name: string; arguments: string }) => {
        calls.push({ name: call.name, arguments: safeJson(call.arguments) });
        return { forModel: { ok: true, op: call.name.replace("memory_", ""), id: `m${calls.length}` } };
      },
    };
    const stream = scenario.memoryTools
      ? memoryTools.streamWithMemoryTools({ stream: provider.streamDeepSeek, messages: sent, system, options, session })
      : provider.streamDeepSeek(sent, system, options);
    const started = Date.now();
    let raw = "";
    let usage: unknown = null;
    let finishReason: string | null = null;
    for await (const delta of stream) {
      if (delta.text) raw += delta.text;
      if (delta.usage) usage = delta.usage;
      if (delta.finishReason) finishReason = delta.finishReason;
      if (delta.toolCalls) for (const piece of delta.toolCalls) calls.push({ partial: piece });
    }
    turns.push({ student: index === 0 ? content : said, raw, toolCalls: calls.filter((item: any) => !item.partial), usage, finishReason, ms: Date.now() - started });
    const shown = visible(raw) || raw;
    const marker = raw.match(/<node-evaluation>[\s\S]*?<\/node-evaluation>/)?.[0];
    messages.push({ role: "assistant", content: keepMarkers && marker ? `${marker}\n${shown}` : shown });
  }
  return { scenario, system, turns };
}

function safeJson(value: string) {
  try { return JSON.parse(value); } catch { return value; }
}

function markdown(results: Awaited<ReturnType<typeof runScenario>>[]) {
  const lines = [`# 提示词测评 · ${label}`, "", `代码目录：${root}`, `深度思考：${thinking ? "开" : "关"}`, ""];
  for (const { scenario, turns } of results) {
    lines.push(`## ${scenario.id}（${scenario.subject}/${scenario.mode}${scenario.stage ? `/${scenario.stage}` : ""}）`, "", `> 要看：${scenario.goal}`, "");
    for (const [index, turn] of turns.entries()) {
      lines.push(`**学生 ${index + 1}：**`, "", "```text", turn.student, "```", "", `**AI ${index + 1}：**（${turn.ms} ms，${(turn.usage as any)?.completion_tokens ?? "?"} 输出 token）`, "", "```text", turn.raw, "```", "");
      if (turn.toolCalls.length) lines.push(`记忆工具调用：\`${JSON.stringify(turn.toolCalls)}\``, "");
    }
  }
  return lines.join("\n");
}

const key = apiKey();
const selected = SCENARIOS.filter((item) => !only || only.includes(item.id))
  .flatMap((item) => Array.from({ length: repeat }, (_, index) => (repeat > 1 ? { ...item, id: `${item.id}#${index + 1}` } : item)));
const results: Awaited<ReturnType<typeof runScenario>>[] = new Array(selected.length);
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < selected.length) {
    const index = next++;
    try {
      results[index] = await runScenario(selected[index], key);
      console.log(`✓ ${selected[index].id}`);
    } catch (cause) {
      console.log(`✗ ${selected[index].id}: ${(cause as Error).message}`);
      results[index] = { scenario: selected[index], system: "", turns: [{ student: "", raw: `（失败：${(cause as Error).message}）`, toolCalls: [], usage: null, finishReason: null, ms: 0 }] };
    }
  }
}));
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${label}.md`), markdown(results));
writeFileSync(join(outDir, `${label}.json`), JSON.stringify(results.map(({ scenario, turns }) => ({ id: scenario.id, turns })), null, 2));
writeFileSync(join(outDir, `${label}-diagrams.json`), JSON.stringify({ diagramsEnabled, locale, metrics: diagramMetrics(results) }, null, 2));
const usage = results.flatMap((item) => item.turns).reduce((sum, turn: any) => ({
  input: sum.input + (turn.usage?.prompt_tokens || 0), output: sum.output + (turn.usage?.completion_tokens || 0),
}), { input: 0, output: 0 });
console.log(`输出：${join(outDir, `${label}.md`)}；输入 ${usage.input} token，输出 ${usage.output} token`);
