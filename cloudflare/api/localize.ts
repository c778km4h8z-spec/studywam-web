import { LOCALE_HEADER, localeFromHeader, translateServerText, type Locale } from "../../shared/i18n.ts";

/** 响应里放「给用户看的提示」的字段；其它字段（用户内容、代码、数据）不碰。 */
const MESSAGE_KEYS = new Set(["error", "message", "note", "notice", "detail"]);
/** 过大的响应（通常是题目、对话数据）不值得为了几条提示整体重写。 */
const MAX_TRANSLATED_BYTES = 2 * 1024 * 1024;

function translateMessages(value: unknown, locale: Locale): unknown {
  if (Array.isArray(value)) return value.map((item) => translateMessages(item, locale));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = typeof item === "string" && MESSAGE_KEYS.has(key)
      ? translateServerText(item, locale)
      : translateMessages(item, locale);
  }
  return out;
}

export function requestLocale(request: Request): Locale {
  return localeFromHeader(request.headers.get(LOCALE_HEADER));
}

function translateEventLine(line: string, locale: Locale): string {
  if (!line.startsWith("data:")) return line;
  const payload = line.slice(5).trim();
  if (!payload.startsWith("{") && !payload.startsWith("[")) return line;
  try {
    return `data: ${JSON.stringify(translateMessages(JSON.parse(payload), locale))}`;
  } catch {
    return line;
  }
}

/** 流式回答（SSE）逐行处理：只改 `data:` 里 JSON 的提示字段，按行即时转发，不攒整段。 */
function localizeEventStream(body: ReadableStream<Uint8Array>, locale: Locale): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let pending = "";
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      if (lines.length) controller.enqueue(encoder.encode(lines.map((line) => translateEventLine(line, locale)).join("\n") + "\n"));
    },
    flush(controller) {
      pending += decoder.decode();
      if (pending) controller.enqueue(encoder.encode(translateEventLine(pending, locale)));
    },
  }));
}

/**
 * 英文界面发来的请求：把响应里已登记的中文提示换成英文（shared/copy 里登记的对照）。
 * JSON 整体处理，SSE 逐行处理；中文请求和其它类型原样返回。
 */
export async function localizeResponse(request: Request, response: Response): Promise<Response> {
  const locale = requestLocale(request);
  if (locale === "zh") return response;
  const type = response.headers.get("Content-Type") || "";
  if (!response.body) return response;
  if (type.includes("text/event-stream")) {
    const headers = new Headers(response.headers);
    headers.delete("Content-Length");
    return new Response(localizeEventStream(response.body, locale), { status: response.status, statusText: response.statusText, headers });
  }
  if (!type.includes("application/json")) return response;
  const declared = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > MAX_TRANSLATED_BYTES) return response;
  const text = await response.text();
  let body = text;
  if (text.length <= MAX_TRANSLATED_BYTES) {
    try {
      body = JSON.stringify(translateMessages(JSON.parse(text), locale));
    } catch {
      body = text;
    }
  }
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}
