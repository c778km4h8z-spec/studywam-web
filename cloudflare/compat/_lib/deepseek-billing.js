// 模型调用与计费以 cloudflare/api/ai/deepseek-billing.js 为正本
// （AGENTS.md「模块边界」D1、docs/HARNESS_PLAN.md 第 4 批）。
// 这里只保留旧协议的默认值：调用方没有显式传入凭证或 Qwen 配置时，从 process.env 读取。
// 线上 Worker 一律显式注入凭证和原生调用函数，不经过这些默认值。
import { readQwenConfig } from "../../../shared/qwen.ts";
import {
  callDeepSeek as callDeepSeekWithOptions,
  callQwen as callQwenWithOptions,
} from "../../api/ai/deepseek-billing.js";

export * from "../../api/ai/deepseek-billing.js";

export function callDeepSeek(messages, system, options = {}) {
  return callDeepSeekWithOptions(messages, system, {
    ...options,
    apiKey: options.apiKey ?? process.env.DEEPSEEK_API_KEY,
  });
}

export function callQwen(messages, system, options = {}) {
  const config = readQwenConfig(process.env);
  return callQwenWithOptions(messages, system, {
    ...options,
    apiKey: options.apiKey || config.apiKey,
    baseUrl: options.baseUrl || config.baseUrl,
    model: options.model || config.model,
  });
}
