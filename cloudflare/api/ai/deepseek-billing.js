import { fetchDeepSeekChat } from "./aiGateway.ts";
import { readStreamChunk, releaseStreamReader } from "../../../shared/streamReader.ts";
import { currentStudyTiming, timedStudyStage } from "../../../cloudflare/compat/_lib/study-timing.ts";
// Runtime port of existing provider/billing protocol; credentials are explicit request options.
const randomUUID = () => crypto.randomUUID();
import { normalizeModelKey } from "../../../shared/billing.ts";
import {
  DEEPSEEK_MAX_OUTPUT_TOKENS,
  mergeDeepSeekProviderUsage,
} from "../../../shared/tokenBilling.ts";
import {
  affordableProviderOutputBudget,
  calculateProviderCredits,
  WEB_TOOL_CREDITS_PER_CALL,
  webToolCallsFrom,
  estimateProviderReservation,
  normalizeProviderUsage,
} from "../../../shared/providerTokenBilling.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../../../shared/deepseekModels.ts";
import {
  displayedTopupPercentage,
  remainingPercentage,
} from "../../../shared/usagePercentage.ts";
import {
  QWEN_DEFAULT_MODEL,
  QWEN_MAX_COMPLETION_TOKENS,
  qwenChatCompletionsEndpoint,
  readQwenConfig,
} from "../../../shared/qwen.ts";
import { SseParser } from "../../../shared/sse.ts";
import { entitlementResult } from "../entitlement.ts";
import { hasPendingAdvanceOrder } from "../../../cloudflare/compat/_lib/advance-orders.js";
import { executionLostError } from "../../../cloudflare/compat/_lib/job-execution-fencing.ts";

import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import {
  addTokenBillingDiagnostics,
  callIdempotentTokenBillingRpc,
} from "./idempotentTokenBillingRpc.ts";
export class UsageHttpError extends Error {
  constructor(statusCode, message, reason) {
    super(message);
    this.statusCode = statusCode;
    this.reason = reason;
  }
}

function messageHasImage(message) {
  return Array.isArray(message.content) && message.content.some((block) => block.type === "image");
}

// 把 Anthropic 风格的 content block 转成 OpenAI 兼容格式。
function toOpenAIContent(content) {
  if (typeof content === "string") return content;
  return content.map((block) => {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "image") {
      return {
        type: "image_url",
        image_url: { url: `data:${block.source.media_type};base64,${block.source.data}` },
      };
    }
    return block;
  });
}

export function textFromContent(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => {
      if (typeof block === "string") return block;
      if (typeof block?.text === "string") return block.text;
      return "";
    })
    .filter(Boolean)
    .join("\n")
    .trim();
}

export function extractAssistantText(data) {
  const chatText = textFromContent(data?.choices?.[0]?.message?.content);
  if (chatText) return chatText;

  // 防御性兼容 Responses API 的可见输出形状。reasoning_content 是内部推理，不能展示。
  if (typeof data?.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }
  const outputBlocks = Array.isArray(data?.output)
    ? data.output
        .filter((item) => item?.type === "message" || item?.role === "assistant")
        .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
    : [];
  return textFromContent(outputBlocks);
}

export function createDeepSeekRequest(
  messages,
  system,
  {
    reasoningEffort = "high",
    thinkingEnabled = true,
    maxTokens = DEEPSEEK_MAX_OUTPUT_TOKENS,
    responseFormat = null,
    stream = false,
    // 学习记忆工具（docs/LEARNING_MEMORY_PLAN.md §6）。带工具时纯文字消息必须用分块数组，
    // 否则模型不会调用工具（第 0 批验证）；extraMessages 是续写时的工具调用与结果，按供应商格式原样追加。
    tools = null,
    extraMessages = [],
  } = {}
) {
  const withTools = Array.isArray(tools) && tools.length > 0;
  const request = {
    model: DEEPSEEK_V41_FLASH_MODEL,
    // DeepSeek 的思考模式继续保留；max_tokens 同时覆盖内部推理和可见答案。
    thinking: { type: thinkingEnabled ? "enabled" : "disabled" },
    ...(thinkingEnabled ? { reasoning_effort: reasoningEffort } : {}),
    max_tokens: maxTokens,
    messages: [
      { role: "system", content: system },
      ...messages.map((message) => ({
        role: message.role,
        content: withTools && message.role === "user" && typeof message.content === "string"
          ? [{ type: "text", text: message.content }]
          : toOpenAIContent(message.content),
      })),
      ...extraMessages,
    ],
    ...(withTools ? { tools } : {}),
    ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
  };
  if (responseFormat) request.response_format = { type: responseFormat };
  return request;
}

export function createQwenRequest(
  messages,
  system,
  {
    model = QWEN_DEFAULT_MODEL,
    maxCompletionTokens = QWEN_MAX_COMPLETION_TOKENS,
    enableThinking = true,
    thinkingBudget = 8192,
    responseFormat = null,
  } = {}
) {
  const normalizedMaxCompletionTokens = Math.max(
    1,
    Math.min(QWEN_MAX_COMPLETION_TOKENS, Math.floor(maxCompletionTokens))
  );
  const request = {
    model,
    max_completion_tokens: normalizedMaxCompletionTokens,
    enable_thinking: Boolean(enableThinking),
    messages: [
      { role: "system", content: system },
      ...messages.map((message) => ({ role: message.role, content: toOpenAIContent(message.content) })),
    ],
  };
  if (request.enable_thinking && Number.isFinite(thinkingBudget) && thinkingBudget > 0) {
    request.thinking_budget = Math.min(
      normalizedMaxCompletionTokens,
      Math.floor(thinkingBudget)
    );
  }
  if (responseFormat) request.response_format = { type: responseFormat };
  return request;
}

// 服务商的原始报错只能进服务器日志，不能直接甩给用户看：那些话通常是英文的
// 技术信息，用户看不懂，只会理解成"这个网站坏了"。这里统一翻译成"用户能据此
// 决定下一步做什么"的说法。
const IMAGE_FAILURE_PATTERN =
  /image|vision|multimodal|media|base64|payload|too large|request entity|图片|图像/i;

// 讲题检查的 Context Planner（P1）应该在请求发出前就把内容安全地放进单次
// 请求预算，或者自动分段，正常情况下请求不会真的撞到 provider 的上下文
// 上限。这里是那道规划万一失效时的最后一道分类：跟网络故障、限流、额度
// 耗尽分开报告，不能笼统地说成"模型服务暂时不可用"——那会让学生以为
// 重试就好，但同样的内容重试大概率还是超限，需要精简内容而不是等一等。
const CONTEXT_OVERFLOW_PATTERN =
  /context[_ ]length|context window|maximum context|too many tokens|token limit|exceeds? the .*context|超出.*上下文|上下文长度|超出.*token/i;

const PROVIDER_BALANCE_PATTERN =
  /insufficient balance|insufficient funds|insufficient quota|payment required|余额不足|欠费|余额不够|账户余额/i;

export function classifyProviderFailure(status, providerMessage, hasImage) {
  // 报错原文明确提到上下文/token 超限时，这条判断优先于"带图请求"的宽松
  // 400/413 归类——不然一个明确说"超出上下文长度"的报错会被误判成图片问题，
  // 提示会让学生去换图片，而真正该做的是精简文字内容或分段。
  if (CONTEXT_OVERFLOW_PATTERN.test(providerMessage)) return "provider_context_overflow";
  // 带图请求失败时，400/413 和带图片字样的报错基本都是图片本身的问题
  // （太大、格式不对、识别不了），单独归一类，提示才能给到有用的建议。
  if (hasImage && (status === 400 || status === 413 || IMAGE_FAILURE_PATTERN.test(providerMessage))) {
    return "image_recognition_failed";
  }
  if (status === 429) return "ai_rate_limited";
  if (status === 402 || PROVIDER_BALANCE_PATTERN.test(providerMessage)) {
    return "ai_provider_insufficient_balance";
  }
  return "ai_provider_error";
}

function providerFailureMessage(reason) {
  if (reason === "image_recognition_failed") {
    return usageServerCopy.imageUnreadable;
  }
  if (reason === "provider_context_overflow") {
    return usageServerCopy.inputTooLong;
  }
  if (reason === "ai_rate_limited") {
    return usageServerCopy.modelBusy;
  }
  if (reason === "ai_provider_insufficient_balance") {
    return usageServerCopy.modelProviderQuotaEmpty;
  }
  return usageServerCopy.modelUnavailable;
}

async function requestJson(
  url,
  apiKey,
  requestBody,
  fetchImpl,
  { hasImage = false, timeoutMs = 0, signal } = {}
) {
  let response;
  let data = null;
  let timeoutId = null;
  let timedOut = false;
  const controller = signal || (Number.isFinite(timeoutMs) && timeoutMs > 0)
    ? new AbortController()
    : null;
  const abortFromParent = () => controller?.abort(signal?.reason);
  signal?.addEventListener("abort", abortFromParent, { once: true });
  if (signal?.aborted) abortFromParent();
  try {
    signal?.throwIfAborted();
    if (controller && timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    }
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(requestBody),
      ...(controller ? { signal: controller.signal } : {}),
    });
    currentStudyTiming()?.mark("provider_headers");
    try {
      data = await response.json();
    } catch (cause) {
      if (timedOut || signal?.aborted) throw cause;
      // 网关超时页、限流页这类非 JSON 响应；下面按状态码统一处理。
      data = null;
    }
  } catch (cause) {
    signal?.throwIfAborted();
    if (timedOut) {
      /* Runtime logging is emitted at the native boundary. */
      const error = new Error(usageServerCopy.modelTimeout);
      error.statusCode = 504;
      error.reason = "ai_provider_timeout";
      throw error;
    }
    // fetch 本身就抛了：连不上模型服务（DNS、断网、TLS、连接被拒）。
    // 这是服务器到供应商之间的连接故障，不能据此断言用户设备网络有问题。
    // Do not print the native error object: gateways sometimes include a
    // reflected request URL/body in it, and this request may contain a study
    // photo or private homework text.
    /* Runtime logging is emitted at the native boundary. */
    const error = new Error(usageServerCopy.modelUnreachable);
    error.statusCode = 502;
    error.reason = "network_error";
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abortFromParent);
  }

  if (!response.ok) {
    const providerMessage = String(data?.error?.message || data?.message || "");
    const reason = classifyProviderFailure(response.status, providerMessage, hasImage);
    // Provider messages can reflect user input. Keep the operational status in
    // logs but deliberately exclude the provider response body.
    /* Runtime logging is emitted at the native boundary. */
    const error = new Error(providerFailureMessage(reason));
    // 服务商的 429 不能原样返回：我们自己的 429 表示"额度用完"，混在一起前端
    // 没法区分，会把"服务商繁忙"显示成"你的额度没了"。
    error.statusCode = 502;
    error.reason = reason;
    error.upstreamStatus = response.status;
    error.providerRequestId = response.headers?.get?.("x-request-id")
      || response.headers?.get?.("request-id")
      || data?.request_id
      || data?.requestId
      || null;
    throw error;
  }

  if (!data) {
    const error = new Error(usageServerCopy.modelBadResponse);
    error.statusCode = 502;
    error.reason = "invalid_response";
    error.upstreamStatus = response.status;
    error.providerRequestId = response.headers?.get?.("x-request-id")
      || response.headers?.get?.("request-id")
      || null;
    throw error;
  }
  return data;
}

async function requestDeepSeek(apiKey, requestBody, fetchImpl, options) {
  return requestJson(
    "https://api.deepseek.com/chat/completions",
    apiKey,
    requestBody,
    (url, init) => fetchDeepSeekChat(url, init, fetchImpl),
    options
  );
}

async function requestQwen(apiKey, baseUrl, requestBody, fetchImpl, options) {
  return requestJson(
    qwenChatCompletionsEndpoint(baseUrl),
    apiKey,
    requestBody,
    fetchImpl,
    options
  );
}

async function* parseProviderStream(response, signal) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const error = new Error(usageServerCopy.modelNoStream);
    error.statusCode = 502;
    error.reason = "stream_failed";
    throw error;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  let sawDone = false;
  let completed = false;
  try {
    const consume = (event) => {
      if (!event.data.trim()) return;
      if (event.data.trim() === "[DONE]") {
        sawDone = true;
        return;
      }
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        const error = new Error(usageServerCopy.modelStreamIncomplete);
        error.statusCode = 502;
        error.reason = "stream_malformed";
        throw error;
      }
      const choice = data?.choices?.[0] || {};
      const content = choice?.delta?.content;
      const reasoning = choice?.delta?.reasoning_content;
      const toolCalls = choice?.delta?.tool_calls;
      return {
        ...(typeof content === "string" ? { text: content } : {}),
        // 只在服务端累积：思考内容续写时要回传，工具调用由服务端执行，都不推给前端。
        // thinking 只是「这一段是推理」的标记，前端据此显示思考进度，永远拿不到 reasoning 原文。
        ...(typeof reasoning === "string" && reasoning ? { reasoning, thinking: true } : {}),
        ...(Array.isArray(toolCalls) && toolCalls.length ? { toolCalls } : {}),
        ...(data?.usage && typeof data.usage === "object" ? { usage: data.usage } : {}),
        ...(choice.finish_reason ? { finishReason: choice.finish_reason } : {}),
        ...(data?.id ? { providerRequestId: data.id } : {}),
      };
    };

    while (!sawDone) {
      if (signal?.aborted) throw Object.assign(new Error(usageServerCopy.requestAborted), { name: "AbortError", reason: "stream_aborted" });
      const { done, value } = await readStreamChunk(reader, signal);
      if (done) break;
      for (const event of parser.push(decoder.decode(value, { stream: true }))) {
        const delta = consume(event);
        if (delta) yield delta;
      }
    }
    const tail = decoder.decode();
    for (const event of parser.push(tail)) {
      const delta = consume(event);
      if (delta) yield delta;
    }
    for (const event of parser.end()) {
      const delta = consume(event);
      if (delta) yield delta;
    }
    if (!sawDone) {
      const error = new Error(usageServerCopy.modelStreamEnded);
      error.statusCode = 502;
      error.reason = "stream_incomplete";
      throw error;
    }
    completed = true;
  } catch (cause) {
    if (signal?.aborted) {
      throw Object.assign(new Error(usageServerCopy.requestAborted), { name: "AbortError", reason: "stream_aborted" });
    }
    if (cause?.reason) throw cause;
    const error = new Error(usageServerCopy.modelStreamBroken);
    error.statusCode = 502;
    error.reason = "network_error";
    throw error;
  } finally {
    releaseStreamReader(reader, !completed || sawDone);
  }
}

export async function* streamDeepSeek(
  messages,
  system,
  {
    apiKey = "",
    fetchImpl = fetch,
    reasoningEffort = "high",
    thinkingEnabled = true,
    maxTokens = DEEPSEEK_MAX_OUTPUT_TOKENS,
    responseFormat = null,
    timeoutMs = 0,
    signal,
    tools = null,
    extraMessages = [],
    // P6 实时状态：推理原文只在服务端交给这个回调累积、做摘要，不进任何响应。
    onReasoning = null,
  } = {}
) {
  if (!apiKey) throw new Error("Missing DEEPSEEK_API_KEY environment variable");

  const controller = new AbortController();
  currentStudyTiming()?.mark("provider_start");
  let timedOut = false;
  let timeoutId = null;
  let providerUsage = null;
  let providerRequestId = null;
  const abortFromParent = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abortFromParent, { once: true });
  if (signal?.aborted) abortFromParent();
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  try {
    let response;
    try {
      response = await fetchDeepSeekChat("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(createDeepSeekRequest(messages, system, {
          reasoningEffort,
          thinkingEnabled,
          maxTokens,
          responseFormat,
          stream: true,
          tools,
          extraMessages,
        })),
        signal: controller.signal,
      }, fetchImpl);
    } catch (cause) {
      if (timedOut) {
        const error = new Error(usageServerCopy.modelTimeout);
        error.statusCode = 504;
        error.reason = "ai_provider_timeout";
        error.providerUsage = providerUsage;
        throw error;
      }
      if (signal?.aborted) {
        const error = Object.assign(new Error(usageServerCopy.requestAborted), { name: "AbortError", reason: "stream_aborted" });
        error.providerUsage = providerUsage;
        throw error;
      }
      const error = new Error(usageServerCopy.modelUnreachable);
      error.statusCode = 502;
      error.reason = "network_error";
      error.providerUsage = providerUsage;
      throw error;
    }

    if (!response.ok) {
      let data = null;
      try { data = await response.json(); } catch { /* non-JSON upstream error */ }
      const providerMessage = String(data?.error?.message || data?.message || "");
      const reason = classifyProviderFailure(response.status, providerMessage, false);
      const error = new Error(providerFailureMessage(reason));
      error.statusCode = 502;
      error.reason = reason;
      error.upstreamStatus = response.status;
      error.providerRequestId = response.headers?.get?.("x-request-id")
        || response.headers?.get?.("request-id")
        || data?.request_id
        || data?.requestId
        || null;
      throw error;
    }

    currentStudyTiming()?.mark("provider_headers");
    for await (const delta of parseProviderStream(response, controller.signal)) {
      if (delta.text?.trim()) currentStudyTiming()?.mark("provider_first_answer");
      if (delta.usage) providerUsage = delta.usage;
      if (delta.providerRequestId) providerRequestId = delta.providerRequestId;
      delta.providerRequestId = providerRequestId;
      if (delta.reasoning && typeof onReasoning === "function") {
        try { onReasoning(delta.reasoning); } catch { /* 状态摘要出错不影响主回答 */ }
      }
      yield delta;
    }
    currentStudyTiming()?.mark("provider_stream_complete");
  } catch (error) {
    if (timedOut && error?.reason === "stream_aborted") {
      const timeoutError = new Error(usageServerCopy.modelTimeout);
      timeoutError.statusCode = 504;
      timeoutError.reason = "ai_provider_timeout";
      timeoutError.providerUsage = providerUsage;
      timeoutError.providerRequestId = providerRequestId;
      throw timeoutError;
    }
    if (providerUsage && !error.providerUsage) error.providerUsage = providerUsage;
    if (providerRequestId && !error.providerRequestId) error.providerRequestId = providerRequestId;
    throw error;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abortFromParent);
  }
}

export async function callDeepSeek(
  messages,
  system,
  {
    apiKey = "",
    fetchImpl = fetch,
    reasoningEffort = "high",
    thinkingEnabled = true,
    // 可以传布尔值（旧用法），也可以传一个函数——函数会在"第一次调用已经拿到
    // 结果、正要决定要不要发起第二次调用"的那一刻才被调用，这样才能反映第一次
    // 调用实际花了多久，而不是调用之前预先算好就不再更新的一个死值。
    retryOnEmpty = true,
    maxTokens = DEEPSEEK_MAX_OUTPUT_TOKENS,
    responseFormat = null,
    timeoutMs = 0,
    signal,
  } = {}
) {
  if (!apiKey) throw new Error("Missing DEEPSEEK_API_KEY environment variable");

  const hasImage = messages.some(messageHasImage);
  // timeoutMs 是这一轮 provider 调用可使用的总预算，不是每次重试各自的预算。
  // 如果第一次返回空内容或被截断，第二次只能使用剩余时间，不能再次拿到完整
  // timeoutMs，否则一次请求可能连续等待两段完整超时，撞上 Netlify 的同步网关。
  const providerStartedAt = Date.now();
  const remainingTimeoutMs = () => {
    if (!(Number.isFinite(timeoutMs) && timeoutMs > 0)) return 0;
    return Math.max(1, timeoutMs - (Date.now() - providerStartedAt));
  };
  let totalProviderUsage = null;
  let data = await requestDeepSeek(
    apiKey,
    createDeepSeekRequest(messages, system, {
      reasoningEffort,
      thinkingEnabled,
      maxTokens,
      responseFormat,
    }),
    fetchImpl,
    { hasImage, timeoutMs, signal }
  );
  totalProviderUsage = mergeDeepSeekProviderUsage(totalProviderUsage, data?.usage);
  let text = extractAssistantText(data);
  let finishReason = data?.choices?.[0]?.finish_reason;

  // 高强度思考偶尔会把输出预算耗尽；即使留下了半截可见文字也不能交给用户。
  // 普通问答仍以 high 强度重试一次；批量检查由调用方关闭重试，避免一次操作产生两次成本。
  // retryOnEmpty 到这里才求值（如果是函数的话）：第一次调用已经真正返回，
  // 花了多久是确定的，用这个时间点判断"还有没有余量再发一次"才有意义。
  const allowRetryOnEmpty =
    typeof retryOnEmpty === "function" ? retryOnEmpty() : Boolean(retryOnEmpty);
  const retryTimeoutMs = remainingTimeoutMs();
  const retryHasBudget = timeoutMs > 0 ? retryTimeoutMs > 1_000 : true;
  if (
    allowRetryOnEmpty &&
    retryHasBudget &&
    (!text || finishReason === "length") &&
    finishReason !== "content_filter" &&
    finishReason !== "tool_calls"
  ) {
    try {
      data = await requestDeepSeek(
        apiKey,
        createDeepSeekRequest(messages, system, {
          reasoningEffort: "high",
          thinkingEnabled,
          maxTokens,
          responseFormat,
        }),
        fetchImpl,
        { hasImage, timeoutMs: retryTimeoutMs, signal }
      );
    } catch (error) {
      // 第一次虽然被长度截断，但已经产生的 provider 用量不能因为第二次重试
      // 在网络层失败就丢掉；交给 handler 按真实的累计 usage 结算。
      if (totalProviderUsage) error.providerUsage = totalProviderUsage;
      throw error;
    }
    totalProviderUsage = mergeDeepSeekProviderUsage(totalProviderUsage, data?.usage);
    text = extractAssistantText(data);
    finishReason = data?.choices?.[0]?.finish_reason;
  }

  if (finishReason === "length" || !text) {
    const error = new Error(
      finishReason === "length"
        ? usageServerCopy.outputTooLong
        : usageServerCopy.emptyReply
    );
    error.statusCode = 502;
    error.reason = finishReason === "length" ? "ai_output_truncated" : "empty_ai_response";
    error.providerUsage = totalProviderUsage;
    error.finishReason = finishReason || null;
    error.providerRequestId = data?.id || data?.request_id || data?.requestId || null;
    throw error;
  }
  return {
    content: [{ type: "text", text }],
    providerUsage: totalProviderUsage,
    finishReason: finishReason || null,
    providerRequestId: data?.id || data?.request_id || data?.requestId || null,
  };
}

export async function callQwen(
  messages,
  system,
  {
    apiKey,
    baseUrl,
    model,
    fetchImpl = fetch,
    maxTokens = QWEN_MAX_COMPLETION_TOKENS,
    enableThinking = true,
    thinkingBudget = 8192,
    responseFormat = null,
    timeoutMs = 0,
  } = {}
) {
  const config = readQwenConfig({});
  const resolvedApiKey = apiKey || config.apiKey;
  if (!resolvedApiKey) {
    const error = new Error("Missing QWEN_API_KEY environment variable");
    error.statusCode = 500;
    error.reason = "qwen_api_key_missing";
    throw error;
  }

  const data = await requestQwen(
    resolvedApiKey,
    baseUrl || config.baseUrl,
    createQwenRequest(messages, system, {
      model: model || config.model,
      maxCompletionTokens: maxTokens,
      enableThinking,
      thinkingBudget,
      responseFormat,
    }),
    fetchImpl,
    { hasImage: messages.some(messageHasImage), timeoutMs }
  );
  const text = extractAssistantText(data);
  const finishReason = data?.choices?.[0]?.finish_reason || null;
  if (finishReason === "length" || !text) {
    const error = new Error(
      finishReason === "length"
        ? usageServerCopy.outputTooLong
        : usageServerCopy.emptyReply
    );
    error.statusCode = 502;
    error.reason = finishReason === "length" ? "ai_output_truncated" : "empty_ai_response";
    error.providerUsage = data?.usage || null;
    error.finishReason = finishReason;
    error.upstreamStatus = 200;
    error.providerRequestId = data?.request_id || data?.requestId || data?.id || null;
    throw error;
  }
  return {
    content: [{ type: "text", text }],
    providerUsage: data?.usage || null,
    finishReason,
    upstreamStatus: 200,
    providerRequestId: data?.request_id || data?.requestId || data?.id || null,
  };
}

export async function consumeSubscriptionUsage(client, userId, modelKey) {
  const selectedModel = normalizeModelKey(modelKey);
  const { data, error } = await client.rpc("consume_subscription_usage", {
    target_user_id: userId,
    requested_model: selectedModel,
    usage_weight: 1,
  });
  if (error) {
    const migrationError = /consume_subscription_usage|plan_key|quota_limit|topup_balance|model_usage|schema cache/i.test(
      error.message || ""
    );
    throw new UsageHttpError(
      migrationError ? 503 : 500,
      migrationError ? usageServerCopy.quotaMigrationPending : usageServerCopy.usageUnavailable,
      migrationError ? "database_migration_required" : "usage_service_error"
    );
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) throw new UsageHttpError(500, usageServerCopy.usageNoResult, "usage_service_error");

  const usage = {
    ...entitlementResult(row, { modelKey: selectedModel }),
    modelAllowed: row.model_allowed !== false,
    reason: row.reason || null,
    // 这次扣的是月度额度还是永久补充包余额——失败退回时要原样退回原处。
    // 迁移脚本没跑之前这一列是 undefined，退回会走月度额度分支（也就是退回
    // 功能未完全生效），不会报错。
    usedTopup: row.used_topup === true,
  };
  if (row.reason === "model_locked") {
    throw new UsageHttpError(403, usageServerCopy.modelNotInPlan, "model_locked");
  }
  // RPC 的 model_allowed 是服务端根据当前套餐、预支状态和补充包状态算出的
  // 权威结果。即使某个旧版 RPC 没填 reason，也不能把未授权模型继续送到供应商。
  if (usage.modelAllowed === false) {
    throw new UsageHttpError(403, usageServerCopy.modelNotInPlan, "model_locked");
  }
  if (row.reason === "quota_exhausted") {
    if (await hasPendingAdvanceOrder(client, userId)) {
      throw new UsageHttpError(
        429,
        usageServerCopy.advanceExhausted,
        "advance_pending_exhausted"
      );
    }
    throw new UsageHttpError(
      429,
      usage.planKey === "free"
        ? usageServerCopy.freeExhausted
        : usageServerCopy.periodExhausted,
      "quota_exhausted"
    );
  }
  return usage;
}

// 额度是在调用模型之前扣的（必须如此：先扣才能挡住并发刷额度）。所以模型这一步
// 一旦失败，就必须把刚扣的原样退回去，否则用户什么都没拿到却被扣了钱——这是最
// 伤信任的一类 bug。退回本身失败只记日志，不能盖掉原始报错。
export async function refundSubscriptionUsage(client, userId, modelKey, usage) {
  const selectedModel = normalizeModelKey(modelKey);
  const { error } = await client.rpc("refund_subscription_usage", {
    target_user_id: userId,
    requested_model: selectedModel,
    usage_weight: 1,
    refund_to_topup: Boolean(usage?.usedTopup),
  });
  if (error) throw error;
}

export async function refundRejectedImageRequest(client, userId, modelKey, usage, error) {
  if (usage?.accessMode === "local_unlimited" || usage?.accessMode === "site_free") return;
  try {
    await refundSubscriptionUsage(client, userId, modelKey, usage);
    error.usageRefunded = true;
  } catch (refundError) {
    /* Runtime logging is emitted at the native boundary. */
  }
}

function rpcRow(data) {
  return Array.isArray(data) ? data[0] : data;
}

function isTokenBillingMigrationError(error) {
  if (error?.migrationError === true) return true;
  const code = String(error?.dbCode || error?.code || "");
  if (["42P01", "42883", "PGRST202", "PGRST204", "PGRST205"].includes(code)) return true;
  if (code) return false;
  return /schema cache|could not find the function|function .* does not exist|relation .* does not exist/i.test(
    error?.message || ""
  );
}

function ledgerBillingError(statusCode, message, reason, rpcName, row) {
  return addTokenBillingDiagnostics(new UsageHttpError(statusCode, message, reason), {}, rpcName, row);
}

export function tokenBillingUsage(row, modelKey, productMode) {
  return {
    ...entitlementResult(row, { modelKey, productMode }),
    usageState: "reserved",
    modelAllowed: row.model_allowed !== false,
    reason: row.reason || null,
    usedTopup: row.used_topup === true,
  };
}

/** @param {any} error
 * @param {string | null} rpcName
 * @returns {never} */
export function tokenBillingError(error, rpcName = null) {
  const wrapped = new UsageHttpError(
    isTokenBillingMigrationError(error) ? 503 : 500,
    isTokenBillingMigrationError(error)
      ? usageServerCopy.tokenMigrationPending
      : usageServerCopy.usageUnavailable,
    isTokenBillingMigrationError(error) ? "database_migration_required" : "usage_service_error"
  );
  addTokenBillingDiagnostics(wrapped, error, rpcName);
  throw wrapped;
}

// 排查"哪一步吃掉了时间"用的耗时日志：不影响返回值，失败也照常抛出。
export async function timed(label, fn) {
  return timedStudyStage(label, fn);
}

export async function throwTokenUsageAccessError(client, userId, row, usage, rpcName = null) {
  if (row.reason === "model_locked" || usage.modelAllowed === false) {
    throw addTokenBillingDiagnostics(
      new UsageHttpError(403, usageServerCopy.modelNotInPlan, "model_locked"),
      {}, rpcName, row,
    );
  }
  if (row.reason === "quota_exhausted") {
    const pending = await hasPendingAdvanceOrder(client, userId);
    if (pending) {
      throw addTokenBillingDiagnostics(
        new UsageHttpError(429, usageServerCopy.advanceExhausted, "advance_pending_exhausted"),
        {}, rpcName, row,
      );
    }
    throw addTokenBillingDiagnostics(
      new UsageHttpError(
        429,
        usage.planKey === "free"
          ? usageServerCopy.freeExhausted
          : usageServerCopy.periodExhausted,
        "quota_exhausted"
      ),
      {}, rpcName, row,
    );
  }
}

export async function reserveTokenUsage(
  client,
  userId,
  modelKey,
  productMode,
  { messages, system, imageCount, maxTokens, pricing }
) {
  if (!pricing?.provider || !pricing?.model || !pricing?.rates) {
    throw new UsageHttpError(500, usageServerCopy.billingConfigIncomplete, "token_pricing_missing");
  }
  // 上一轮如果已经拿到真实 usage、只差余额结算就被中断了，reconcile 现在
  // 折叠进兼容账本 reserve RPC 内部（跟已有的过期预扣回收合并成同一次
  // 数据库调用），不再从这里单独多发一次网络往返。
  const estimate = estimateProviderReservation({
    messages,
    system,
    imageCount,
    maxTokens,
    pricing,
  });
  const reservationKey = randomUUID();
  const reservationArgs = {
      p_target_user_id: userId,
      p_reservation_key: reservationKey,
      p_requested_model: modelKey,
      p_reserved_credits: estimate.reservedCredits,
      p_provider: pricing.provider,
      p_provider_model: pricing.model,
  };
  const { data, error } = await timed("reserve_token_usage", () =>
    callIdempotentTokenBillingRpc(client, "reserve_provider_token_usage", reservationArgs)
  );
  if (error) tokenBillingError(error, "reserve_provider_token_usage");

  const row = rpcRow(data);
  if (!row) throw ledgerBillingError(500, usageServerCopy.usageNoResult, "usage_service_error", "reserve_provider_token_usage", row);
  const usage = tokenBillingUsage(row, modelKey, productMode);
  if (row.ok !== true) {
    await throwTokenUsageAccessError(client, userId, row, usage, "reserve_provider_token_usage");
    throw ledgerBillingError(500, usageServerCopy.usageNoResult, "usage_service_error", "reserve_provider_token_usage", row);
  }

  return reservationFromRow(row, { estimate, pricing, maxTokens, modelKey, productMode, reservationKey });
}

export function reservationFromRow(row, { estimate, pricing, maxTokens, modelKey, productMode, reservationKey }) {
  const usage = tokenBillingUsage(row, modelKey, productMode);
  const reservedCredits = Number(row.reserved_credits) || estimate.reservedCredits;
  const affordableBudget = affordableProviderOutputBudget({
    reservedCredits,
    inputTokenEstimate: estimate.inputTokenEstimate,
    imageTokenEstimate: estimate.imageTokenEstimate,
    pricing,
    providerMaxTokens: maxTokens,
  });

  return {
    reservationKey,
    reservedCredits,
    usedTopup: row.used_topup === true,
    usage,
    estimate,
    pricing,
    maxTokens: affordableBudget.maxTokens,
    status: "reserved",
  };
}

export async function markTokenProviderStarted(client, userId, reservation) {
  const { data, error } = await timed("mark_token_provider_started", () =>
    callIdempotentTokenBillingRpc(client, "mark_deepseek_provider_started", {
      p_target_user_id: userId,
      p_reservation_key: reservation.reservationKey,
    })
  );
  if (error) tokenBillingError(error, "mark_deepseek_provider_started");
  validateTokenProviderStartedRow(rpcRow(data), reservation);
}

/** The durable combined RPC uses the same ledger contract and diagnostics. */
export function validateTokenProviderStartedRow(row, reservation) {
  if (!row || row.ok !== true || row.status !== "provider_started") {
    throw ledgerBillingError(500, usageServerCopy.usageUnavailable, "usage_service_error", "mark_deepseek_provider_started", row);
  }
  reservation.status = "provider_started";
}

function usageAfterTokenSettlement(usage, row) {
  const quotaLimit = usage.quotaLimit;
  const quotaUsed = Number(row.quota_used) || 0;
  const remaining = quotaLimit === null ? null : Math.max(0, quotaLimit - quotaUsed);
  const topupBalance = Number(row.topup_balance) || 0;
  const topupGranted = Number(usage.topupGranted) || topupBalance;
  return {
    ...usage,
    quotaUsed,
    usedCount: Number(row.used_count) || 0,
    remaining,
    topupBalance,
    remainingPercent: remainingPercentage(remaining, quotaLimit),
    topupRemainingPercent: displayedTopupPercentage(topupBalance, topupGranted, remaining),
    usageState: "settled",
    modelUsage: row.model_usage && typeof row.model_usage === "object" ? row.model_usage : {},
  };
}

/**
 * @param {{ pricing: any, executionFence?: import("../../../cloudflare/compat/_lib/job-execution-fencing.ts").ExecutionFence | null }} options
 */
export async function settleTokenUsage(
  client,
  userId,
  reservation,
  providerUsage,
  imageCount,
  options = {}
) {
  const { pricing, executionFence = null } = options;
  if (!pricing?.provider || !pricing?.model || !pricing?.rates) {
    throw new UsageHttpError(500, usageServerCopy.billingConfigIncomplete, "token_pricing_missing");
  }
  const normalized = normalizeProviderUsage(pricing.provider, providerUsage, { imageCount });
  // 没有 usage 时不能把预扣额度退掉，否则服务商已经产生的成本无人承担；
  // 这种极少见的兼容分支按预扣上限结算，并在账本中标记 usage unavailable。
  // 搜索 / 读页的额度加在 token 之后，但不能把本来够用的一轮推成超出预扣（那样整轮会退回）。
  const tokenCredits = normalized.providerUsageAvailable ? calculateProviderCredits(normalized, pricing) : reservation.reservedCredits;
  const webToolCredits = webToolCallsFrom(providerUsage) * WEB_TOOL_CREDITS_PER_CALL;
  const chargedCredits = normalized.providerUsageAvailable && webToolCredits > 0 && tokenCredits <= reservation.reservedCredits
    ? Math.min(reservation.reservedCredits, calculateProviderCredits(normalized, pricing, webToolCredits))
    : tokenCredits;
  const ownershipArgs = executionFence
    ? {
        p_job_id: executionFence.jobId,
        p_execution_attempt: executionFence.executionAttempt,
      }
    : {};
  const settlementArgs = {
    ...ownershipArgs,
    p_target_user_id: userId,
    p_reservation_key: reservation.reservationKey,
    p_input_tokens: normalized.inputTokens,
    p_output_tokens: normalized.outputTokens,
    p_reasoning_tokens: normalized.reasoningTokens,
    p_image_tokens: normalized.imageTokens,
    p_charged_credits: chargedCredits,
    p_provider_usage_available: normalized.providerUsageAvailable,
    p_image_tokens_reported: normalized.imageTokensReported,
  };
  const recordArgs = {
    ...ownershipArgs,
    p_target_user_id: userId,
    p_reservation_key: reservation.reservationKey,
    p_input_tokens: normalized.inputTokens,
    p_output_tokens: normalized.outputTokens,
    p_reasoning_tokens: normalized.reasoningTokens,
    p_image_tokens: normalized.imageTokens,
    p_calculated_credits: chargedCredits,
    p_provider_usage_available: normalized.providerUsageAvailable,
    p_image_tokens_reported: normalized.imageTokensReported,
  };
  let data;
  let error;
  const recordRpcName = executionFence?.recordRpc || "record_deepseek_provider_usage";
  const settlementRpcName = executionFence?.settlementRpc || "settle_deepseek_token_usage";
  // 先单独持久化供应商返回的真实 usage。即使后面的余额结算连续失败，
  // provider_completed 也能阻止过期退款，并为同 key 的恢复结算留下证据。
  ({ data, error } = await timed(
    "record_token_provider_usage",
    () => callIdempotentTokenBillingRpc(client, recordRpcName, recordArgs)
  ));
  if (error) tokenBillingError(error, recordRpcName);
  const recordedRow = rpcRow(data);
  if (!recordedRow && executionFence) throw executionLostError();
  if (
    !recordedRow ||
    recordedRow.ok !== true ||
    !["provider_completed", "settled", "over_budget"].includes(recordedRow.status)
  ) {
    throw ledgerBillingError(502, usageServerCopy.usageRecordFailed, "token_usage_record_failed", recordRpcName, recordedRow);
  }
  reservation.status = recordedRow.status;

  // 同一个 reservation key 的结算是幂等的。有界退避重试可以覆盖“数据库已经
  // 提交成功，但网络响应丢失”以及短暂连接错误，不会重复扣款。
  ({ data, error } = await timed(
    "settle_token_usage",
    () => callIdempotentTokenBillingRpc(client, settlementRpcName, settlementArgs)
  ));
  if (error) tokenBillingError(error, settlementRpcName);
  const row = rpcRow(data);
  if (!row && executionFence) throw executionLostError();
  if (row?.status === "over_budget" && row.reason === "actual_charge_exceeds_reservation") {
    return {
      status: "over_budget",
      overBudget: true,
      usage: usageAfterTokenSettlement(reservation.usage, row),
      billing: {
        provider: pricing.provider,
        providerModel: pricing.model,
        reservedCredits: reservation.reservedCredits,
        chargedCredits: 0,
        calculatedCredits: chargedCredits,
        releasedCredits: Number(row.released_credits) || reservation.reservedCredits,
        inputTokens: normalized.inputTokens,
        cachedInputTokens: normalized.cachedInputTokens,
        outputTokens: normalized.outputTokens,
        reasoningTokens: normalized.reasoningTokens,
        imageTokens: normalized.imageTokens,
        providerUsageAvailable: normalized.providerUsageAvailable,
        imageTokensReported: normalized.imageTokensReported,
      },
    };
  }
  if (!row || row.ok !== true || row.status !== "settled") {
    throw ledgerBillingError(502, usageServerCopy.usageSettleFailed, "token_settlement_failed", settlementRpcName, row);
  }
  return {
    status: "settled",
    overBudget: false,
    usage: usageAfterTokenSettlement(reservation.usage, row),
    billing: {
      provider: pricing.provider,
      providerModel: pricing.model,
      reservedCredits: reservation.reservedCredits,
      chargedCredits: Number(row.charged_credits) || 0,
      releasedCredits: Number(row.released_credits) || 0,
      inputTokens: normalized.inputTokens,
      cachedInputTokens: normalized.cachedInputTokens,
      outputTokens: normalized.outputTokens,
      reasoningTokens: normalized.reasoningTokens,
      imageTokens: normalized.imageTokens,
      providerUsageAvailable: normalized.providerUsageAvailable,
      imageTokensReported: normalized.imageTokensReported,
    },
  };
}

export function throwTokenOverBudget(settlement) {
  const error = new UsageHttpError(
    429,
    usageServerCopy.insufficientBalance,
    "actual_usage_exceeds_balance"
  );
  error.usageRefunded = true;
  error.billing = settlement.billing;
  throw error;
}

/**
 * @param {{ executionFence?: import("../../../cloudflare/compat/_lib/job-execution-fencing.ts").ExecutionFence | null }} options
 */
export async function releaseTokenUsage(client, userId, reservation, reason, options = {}) {
  const { executionFence = null } = options;
  const ownershipArgs = executionFence
    ? {
        p_job_id: executionFence.jobId,
        p_execution_attempt: executionFence.executionAttempt,
      }
    : {};
  const releaseRpcName = executionFence?.releaseRpc || "release_deepseek_token_usage";
  const { data, error } = await timed("release_token_usage", () =>
    client.rpc(releaseRpcName, {
      ...ownershipArgs,
      p_target_user_id: userId,
      p_reservation_key: reservation.reservationKey,
      p_release_reason: reason,
    })
  );
  if (error) throw error;
  const row = rpcRow(data);
  if (!row && executionFence) throw executionLostError();
  if (!row || row.ok !== true || !["released", "settled"].includes(row.status)) {
    throw new Error(row?.reason || "DeepSeek reservation release failed");
  }
  return row;
}
