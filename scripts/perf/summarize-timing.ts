import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { STUDY_TIMING_STAGES, isStudyTimingId, type StudyTimingEvent } from "../../shared/studyTiming.ts";

type Sample = { scenario: string; requestId: string; payloadBytes?: number; retries?: number };
const stages = new Set<string>(STUDY_TIMING_STAGES);
/** Accept JSON arrays, NDJSON and Wrangler's pretty-printed consecutive JSON objects. */
export function parseTimingInput(text: string): unknown[] {
  const values: unknown[] = [];
  let start = -1, depth = 0, quoted = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') { quoted = true; continue; }
    if (c === "{" || c === "[") { if (depth++ === 0) start = i; }
    if (c === "}" || c === "]") { if (--depth === 0) values.push(JSON.parse(text.slice(start, i + 1))); }
  }
  if (depth || quoted) throw new Error("Incomplete JSON input");
  if (!values.length && text.trim()) throw new Error("No JSON input");
  return values;
}
/** Wrapper keys that may carry request/response data; never searched for events. */
const SKIPPED_KEYS = new Set(["headers", "body", "request", "response"]);
export function extractTimingEvents(input: unknown, depth = 0): StudyTimingEvent[] {
  if (depth > 8) return [];
  if (Array.isArray(input)) return input.flatMap(item => extractTimingEvents(item, depth + 1));
  if (typeof input === "string") { try { return extractTimingEvents(JSON.parse(input), depth + 1); } catch { return []; } }
  if (!input || typeof input !== "object") return [];
  const e = input as Record<string, unknown>;
  if (e.kind === "study_timing" && e.version === 1 && isStudyTimingId(e.requestId) && isStudyTimingId(e.spanId)
    && ["browser", "cloudflare", "netlify"].includes(String(e.runtime)) && stages.has(String(e.stage))
    && ["ok", "error"].includes(String(e.outcome)) && typeof e.elapsedMs === "number" && Number.isFinite(e.elapsedMs) && e.elapsedMs >= 0
    && (e.durationMs === undefined || typeof e.durationMs === "number" && Number.isFinite(e.durationMs) && e.durationMs >= 0)) return [e as StudyTimingEvent];
  // Wrangler tail wraps events in logs[].message; Workers Logs exports nest the parsed
  // console.log object under other keys (e.g. source). Only fully validated timing
  // events are returned, and request/response wrappers are never searched.
  return Object.entries(e).flatMap(([key, value]) => SKIPPED_KEYS.has(key) ? [] : extractTimingEvents(value, depth + 1));
}
/** Overlapping exports can repeat the same line; keep one copy of each event. */
export function dedupeTimingEvents(events: StudyTimingEvent[]): StudyTimingEvent[] {
  const seen = new Set<string>();
  return events.filter(e => {
    const key = `${e.spanId}:${e.stage}:${e.elapsedMs}:${e.durationMs ?? ""}:${e.outcome}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
export function percentile(values: number[], p: number): number | undefined {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
const cell = (value: number | undefined) => value === undefined ? "—" : value.toFixed(1);
const safe = (s: string) => s.replace(/[|\r\n]/g, " ");
export function summarizeTiming(events: StudyTimingEvent[], samples: Sample[] = []): string {
  // A Queue adopts its durable ID after send_click. Same-span correlation carries
  // earlier events over; no timestamps from different spans/runtimes are subtracted.
  const spans = new Map<string, StudyTimingEvent[]>();
  for (const e of events) { const key = `${e.runtime}:${e.spanId}`; const list = spans.get(key) || []; list.push(e); spans.set(key, list); }
  const groups = new Map<string, { scenario: string; id: string; values: Map<string, number[]> }>();
  for (const span of spans.values()) {
    const id = span.at(-1)!.requestId;
    const sample = samples.find(s => s.requestId === id);
    const scenario = sample?.scenario || "未标注";
    const key = `${scenario}:${id}`;
    const group = groups.get(key) || { scenario, id, values: new Map<string, number[]>() };
    const add = (metric: string, value: number) => { const values = group.values.get(metric) || []; values.push(value); group.values.set(metric, values); };
    if (span[0].runtime === "browser") {
      const attempts = span.filter(e => e.stage === "request_attempt");
      const lastAttempt = attempts.at(-1);
      if (lastAttempt?.payloadBytes !== undefined) add("载荷 bytes", lastAttempt.payloadBytes);
      if (lastAttempt?.retryCount !== undefined) add("重试次数", lastAttempt.retryCount);
      const click = span.find(e => e.stage === "send_click" && e.outcome === "ok");
      if (click) for (const [stage, label] of Object.entries({ context_ready: "发送前准备 ms", first_answer_received: "到首字 ms", first_visible_frame: "到首个可见帧 ms", response_complete: "到完整结果 ms", save_complete: "到保存完成 ms", extraction_complete: "到识题完成 ms" })) {
        const end = span.find(e => e.stage === stage && e.outcome === "ok");
        if (end && end.elapsedMs >= click.elapsedMs) add(label, end.elapsedMs - click.elapsedMs);
      }
    } else {
      for (const e of span) if (e.durationMs !== undefined && e.outcome === "ok") add(`${e.runtime}/${e.stage} ms`, e.durationMs);
      const start = span.find(e => e.stage === "provider_start");
      for (const stage of ["provider_first_answer", "provider_stream_complete"] as const) {
        const end = span.find(e => e.stage === stage);
        if (start && end && end.elapsedMs >= start.elapsedMs) add(`${span[0].runtime}/${stage} ms`, end.elapsedMs - start.elapsedMs);
      }
    }
    groups.set(key, group);
  }
  const rows = ["# 本地计时汇总", "", "分位数使用 nearest-rank；单位见指标。缺失项为 —，不会补零。浏览器仅统计包含 send_click 的 span；服务端独立计时。", "", "| 场景 | requestId | 指标 | 值 |", "|---|---|---|---:|"];
  const aggregate = new Map<string, { scenario: string; metric: string; values: number[] }>();
  for (const group of groups.values()) {
    const sample = samples.find(s => s.requestId === group.id);
    for (const [metric, value] of [["载荷 bytes", sample?.payloadBytes], ["重试次数", sample?.retries]] as const) if (typeof value === "number" && Number.isFinite(value) && value >= 0) group.values.set(metric, [value]);
    for (const metric of ["到首字 ms", "到首个可见帧 ms", "到完整结果 ms", "到保存完成 ms", "载荷 bytes", "重试次数"]) if (!group.values.has(metric)) group.values.set(metric, []);
    for (const [metric, values] of group.values) {
      // Repeated server durations are total time in that stage for this request.
      const value = values.length ? (metric.startsWith("cloudflare/") || metric.startsWith("netlify/") ? values.reduce((a, b) => a + b, 0) : Math.max(...values)) : undefined;
      rows.push(`| ${safe(group.scenario)} | ${group.id} | ${metric} | ${cell(value)} |`);
      const key = `${group.scenario}:${metric}`;
      const a = aggregate.get(key) || { scenario: group.scenario, metric, values: [] };
      if (value !== undefined) a.values.push(value);
      aggregate.set(key, a);
    }
  }
  rows.push("", "| 场景 | 指标 | 有效样本 n | p50 | p95 |", "|---|---|---:|---:|---:|");
  for (const a of aggregate.values()) rows.push(`| ${safe(a.scenario)} | ${a.metric} | ${a.values.length} | ${cell(percentile(a.values, .5))} | ${cell(percentile(a.values, .95))} |`);
  rows.push("", "载荷为实际 POST JSON UTF-8 字节数；重试为该浏览器 span 的 POST 重发次数（含鉴权重试，不含轮询）。可用 samples 清单补记用户重试；未采集时保持缺失。500 条缓冲区可能覆盖旧事件，应逐小组导出。错误阶段不计入成功耗时。", "");
  return rows.join("\n");
}
/**
 * E12 线上被动采集（PERFORMANCE_PLAN 第 2.8a 批）：只看服务端事件，不需要场景清单。
 * 每个阶段按单次事件统计 durationMs；两个总览指标都在同一个 span 内计算，不跨 span 相减。
 */
export function summarizeServerTiming(events: StudyTimingEvent[]): string {
  const server = dedupeTimingEvents(events.filter(e => e.runtime === "cloudflare"));
  const spans = new Map<string, StudyTimingEvent[]>();
  for (const e of server) { const list = spans.get(e.spanId) || []; list.push(e); spans.set(e.spanId, list); }
  const stageStats = new Map<string, { ok: number[]; errors: number }>();
  for (const e of server) {
    const stat = stageStats.get(e.stage) || { ok: [], errors: 0 };
    if (e.outcome === "error") stat.errors++;
    else if (e.durationMs !== undefined) stat.ok.push(e.durationMs);
    stageStats.set(e.stage, stat);
  }
  const headline = new Map<string, number[]>();
  const add = (metric: string, value: number) => { const list = headline.get(metric) || []; list.push(value); headline.set(metric, list); };
  for (const span of spans.values()) {
    const path = span.some(e => e.stage === "job_claim") ? "后台任务" : "直连";
    const ordered = [...span].sort((a, b) => a.elapsedMs - b.elapsedMs);
    const start = ordered.find(e => e.stage === "provider_start");
    if (!start) continue;
    add(`${path} · 我们的准备时间 ms`, start.elapsedMs);
    const first = ordered.find(e => e.stage === "provider_first_answer" && e.elapsedMs >= start.elapsedMs);
    if (first) add(`${path} · DeepSeek 首字时间 ms`, first.elapsedMs - start.elapsedMs);
    const done = ordered.find(e => e.stage === "provider_stream_complete" && e.elapsedMs >= start.elapsedMs);
    if (done) add(`${path} · DeepSeek 完整输出 ms`, done.elapsedMs - start.elapsedMs);
  }
  const rows = [
    "# 线上服务端计时汇总", "",
    `服务端事件 ${server.length} 条，span ${spans.size} 个。分位数使用 nearest-rank；缺失项为 —，不会补零。`, "",
    "## 总览", "",
    "「我们的准备时间」= 请求进入 Worker（后台任务为开始执行）到开始调用 DeepSeek；「DeepSeek 首字时间」= 开始调用到第一个可见字。", "",
    "| 指标 | 样本 n | p50 | p95 | p99 |", "|---|---:|---:|---:|---:|",
  ];
  for (const metric of ["直连 · 我们的准备时间 ms", "直连 · DeepSeek 首字时间 ms", "直连 · DeepSeek 完整输出 ms", "后台任务 · 我们的准备时间 ms", "后台任务 · DeepSeek 首字时间 ms", "后台任务 · DeepSeek 完整输出 ms"]) {
    const values = headline.get(metric) || [];
    rows.push(`| ${metric} | ${values.length} | ${cell(percentile(values, .5))} | ${cell(percentile(values, .95))} | ${cell(percentile(values, .99))} |`);
  }
  rows.push("", "## 各阶段耗时（durationMs，单次事件）", "", "| 阶段 | 成功 n | 失败 n | p50 | p95 | p99 |", "|---|---:|---:|---:|---:|---:|");
  for (const stage of STUDY_TIMING_STAGES) {
    const stat = stageStats.get(stage);
    if (!stat) continue;
    rows.push(`| ${stage} | ${stat.ok.length} | ${stat.errors} | ${cell(percentile(stat.ok, .5))} | ${cell(percentile(stat.ok, .95))} | ${cell(percentile(stat.ok, .99))} |`);
  }
  rows.push("", "Workers 里的计时只在网络等 I/O 之后前进，适合衡量数据库和模型往返，不适合衡量纯计算。失败事件不计入耗时分位数。", "");
  return rows.join("\n");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const option = (name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const serverOnly = args.includes("--server-only");
  if (serverOnly) args.splice(args.indexOf("--server-only"), 1);
  const output = option("--out"), manifest = option("--samples");
  if (!args.length) throw new Error("Usage: node --experimental-strip-types scripts/perf/summarize-timing.ts browser.json tail.json [--samples samples.json] [--out report.md]\n       node --experimental-strip-types scripts/perf/summarize-timing.ts --server-only logs.json [--out report.md]");
  const events = args.flatMap(path => extractTimingEvents(parseTimingInput(readFileSync(path, "utf8"))));
  const report = serverOnly
    ? summarizeServerTiming(events)
    : summarizeTiming(events, manifest ? JSON.parse(readFileSync(manifest, "utf8")) : []);
  if (output) writeFileSync(output, report); else process.stdout.write(report);
}
