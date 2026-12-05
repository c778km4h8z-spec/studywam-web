import type { ModelRequest, ModelResponse, ModelRole, Provider } from "./learningTypes.ts";
import { createHash } from "node:crypto";
import { BASELINE_SYSTEM, GRADER_SYSTEM, studentSystem } from "./learningPrompts.ts";
import { LEVELS, type RunManifest } from "./learningTypes.ts";

export type ProviderConfig = { endpoint: string; model: string; apiKey: string; deepseek: boolean };
export type DeepSeekBody = (messages: { role: string; content: string }[], system: string, options: { thinkingEnabled: boolean; maxTokens: number; responseFormat: null }) => unknown;

export class ProviderAttemptError extends Error {
  recordedResponse: ModelResponse;
  constructor(response: ModelResponse) {
    super(`Provider attempt failed: ${response.finishReason}`);
    this.recordedResponse = response;
  }
}

export function configFor(role: ModelRole, env: NodeJS.ProcessEnv): ProviderConfig {
  const prefix = role.toUpperCase();
  // Teacher always uses the online DeepSeek provider; only student/grader are replaceable.
  if (role === "teacher") return { endpoint: "https://api.deepseek.com/chat/completions", model: "deepseek-flash", apiKey: env.DEEPSEEK_API_KEY?.trim() || "", deepseek: true };
  const base = env[`${prefix}_BASE_URL`]?.trim() || "https://api.deepseek.com";
  const url = new URL(base);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error(`Invalid ${prefix}_BASE_URL: HTTPS base URL required`);
  const deepseek = url.origin === "https://api.deepseek.com";
  return { endpoint: `${base.replace(/\/$/, "")}/chat/completions`, model: env[`${prefix}_MODEL`]?.trim() || (deepseek ? "deepseek-flash" : ""), apiKey: env[`${prefix}_API_KEY`]?.trim() || (deepseek ? env.DEEPSEEK_API_KEY?.trim() || "" : ""), deepseek };
}

/** Public configuration and protocol only; never hash or serialize credentials. */
export function evaluatorIdentity(env: NodeJS.ProcessEnv): NonNullable<RunManifest["evaluator"]> {
  const pick = (role: "student" | "grader") => {
    const config = configFor(role, env);
    return { endpoint: config.endpoint, model: config.model };
  };
  return { student: pick("student"), grader: pick("grader"), protocolHash: createHash("sha256").update(JSON.stringify({ studentSystems: LEVELS.map(studentSystem), grader: GRADER_SYSTEM, baseline: BASELINE_SYSTEM, temperature: 0, studentMaxTokens: 1_200, graderMaxTokens: 5_000, json: true, protocolVersion: 1 })).digest("hex") };
}

export class CompatibleProvider implements Provider {
  private count = 0;
  private configs: Record<ModelRole, ProviderConfig>;
  private budget: number;
  private deepseekBody: DeepSeekBody;
  private fetcher: typeof fetch;
  private apiKeys: string[];
  constructor(env: NodeJS.ProcessEnv, budget: number, deepseekBody: DeepSeekBody, fetcher: typeof fetch = fetch) {
    this.budget = budget;
    this.deepseekBody = deepseekBody;
    this.fetcher = fetcher;
    if (!Number.isInteger(budget) || budget < 1) throw new Error("A positive explicit call budget is required");
    this.configs = { teacher: configFor("teacher", env), student: configFor("student", env), grader: configFor("grader", env) };
    for (const [role, config] of Object.entries(this.configs)) if (!config.apiKey || !config.model) throw new Error(`Missing model or API key for ${role}`);
    this.apiKeys = [...new Set(Object.values(this.configs).map(config => config.apiKey))];
  }
  private redact(value: string): string { return this.apiKeys.reduce((text, key) => text.split(key).join("[redacted]"), value); }
  async complete(request: ModelRequest): Promise<ModelResponse> {
    if (++this.count > this.budget) throw new Error("Call budget exhausted; no retry");
    const config = this.configs[request.role];
    const [system, ...messages] = request.messages;
    const body = request.role === "teacher"
      ? this.deepseekBody(messages, system.content, { thinkingEnabled: false, maxTokens: request.maxTokens, responseFormat: null })
      : { model: config.model, messages: request.messages, max_tokens: request.maxTokens, temperature: 0, ...(config.deepseek ? { thinking: { type: "disabled" } } : {}), ...(request.json ? { response_format: { type: "json_object" } } : {}) };
    const started = Date.now();
    // No automatic retries: every paid attempt must be budgeted and recorded.
    const failed = (content: string, finishReason: string): never => {
      throw new ProviderAttemptError({ content: this.redact(content), finishReason: this.redact(finishReason), model: this.redact(config.model), usage: { input: 0, output: 0 }, ms: Date.now() - started });
    };
    let response: Response;
    try {
      response = await this.fetcher(config.endpoint, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
    } catch (error) { return failed(`Network attempt ended: ${error instanceof Error ? error.name : "unknown"}`, "network_error"); }
    let raw: string;
    try { raw = await response.text(); } catch { return failed("Response body could not be read", "body_error"); }
    if (!response.ok) return failed(raw, `http_${response.status}`);
    let data;
    try { data = JSON.parse(raw); } catch { return failed(raw, "invalid_json_response"); }
    const choice = data?.choices?.[0];
    const tokens = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
    return { content: typeof choice?.message?.content === "string" ? this.redact(choice.message.content) : "", finishReason: typeof choice?.finish_reason === "string" ? this.redact(choice.finish_reason) : "invalid_response", model: this.redact(typeof data?.model === "string" && data.model.trim() ? data.model.trim() : config.model), usage: { input: tokens(data?.usage?.prompt_tokens), output: tokens(data?.usage?.completion_tokens) }, ms: Date.now() - started };
  }
}
