import { intlLocale } from "../i18n/locale.ts";
import {
  AUTH_SESSION_ERROR_REASON,
  AuthSessionError,
  fetchWithAuthRetry,
  type AuthFailureCallback,
  type AuthFetch,
  type AuthRetryCallback,
  type AuthSessionGetter,
} from "../auth/sessionRequest.ts";
import { paymentCopy } from "../copy/payment.ts";

export class PaymentRequestError extends Error {
  status: number;
  reason: unknown;

  constructor(
    message: string,
    { status = 0, reason = "request_failed" }: { status?: number; reason?: unknown } = {},
  ) {
    super(message);
    this.name = "PaymentRequestError";
    this.status = status;
    this.reason = reason;
  }
}

// 写操作的编号用于服务端 exactly-once 记录。调用方应在一次用户操作开始时
// 生成并保存它；网络失败后重试必须复用同一个编号，服务端才能安全返回第一次结果。
export function createPaymentOperationId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  globalThis.crypto?.getRandomValues?.(bytes);
  const fallback = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${Date.now().toString(36)}-${fallback || Math.random().toString(36).slice(2)}`;
}

export async function paymentRequest(
  action: string,
  payload: Record<string, unknown> = {},
  {
    accessToken = "",
    getSession,
    onAuthRetry,
    onAuthFailure,
    fetchImpl,
    signal,
  }: {
    accessToken?: string;
    getSession?: AuthSessionGetter;
    onAuthRetry?: AuthRetryCallback;
    onAuthFailure?: AuthFailureCallback;
    fetchImpl?: AuthFetch;
    signal?: AbortSignal;
  } = {},
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchWithAuthRetry("/api/manual-payment", {
      accessToken,
      getSession,
      onAuthRetry,
      onAuthFailure,
      fetchImpl,
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action, ...payload }),
    });
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") throw error;
    if (error instanceof AuthSessionError || (error as { reason?: string })?.reason === AUTH_SESSION_ERROR_REASON) {
      throw new PaymentRequestError((error as Error).message, {
        status: (error as { status?: number }).status as number,
        reason: AUTH_SESSION_ERROR_REASON,
      });
    }
    throw new PaymentRequestError(paymentCopy.network, { reason: "network_error" });
  }

  let data: Record<string, unknown> = {};
  try {
    data = await response.json();
  } catch {
    // 统一在下面转换成用户可理解的错误，避免显示原始服务器内容。
  }

  if (!response.ok) {
    throw new PaymentRequestError(String(data.error || paymentCopy.unavailable), {
      status: response.status,
      reason: data.reason,
    });
  }
  return data;
}

export function buildClaimUrl(orderId: unknown, claimToken: unknown): string {
  const url = new URL(window.location.origin + window.location.pathname);
  url.searchParams.set("payment-claim", String(claimToken));
  url.searchParams.set("order", String(orderId));
  return url.toString();
}

// ---- 监听式自动支付（vmq 协议兼容） ----

export type ListenChannel = "wechat" | "alipay";

export interface ListenChannelAvailability {
  wechat: boolean;
  alipay: boolean;
}

export async function listenChannelAvailability({
  accessToken = "",
  getSession,
  onAuthRetry,
  onAuthFailure,
  fetchImpl,
  signal,
}: {
  accessToken?: string;
  getSession?: AuthSessionGetter;
  onAuthRetry?: AuthRetryCallback;
  onAuthFailure?: AuthFailureCallback;
  fetchImpl?: AuthFetch;
  signal?: AbortSignal;
} = {}): Promise<ListenChannelAvailability> {
  const data = await listenPaymentRequest("/channels", {
    accessToken,
    getSession,
    onAuthRetry,
    onAuthFailure,
    fetchImpl,
    signal,
  });
  const channels = (data.channels as Record<string, boolean> | undefined) ?? {};
  return { wechat: channels.wechat === true, alipay: channels.alipay === true };
}

export interface ListenOrder {
  orderId: string;
  status: string;
  amountCents: number;
  currency: string;
  planKey: string | null;
  channel: ListenChannel | null;
  expiresAt: string | null;
  matchNote: string | null;
}

export async function listenPaymentRequest(
  path: string,
  {
    method = "GET",
    body,
    accessToken = "",
    getSession,
    onAuthRetry,
    onAuthFailure,
    fetchImpl,
    signal,
  }: {
    method?: string;
    body?: Record<string, unknown>;
    accessToken?: string;
    getSession?: AuthSessionGetter;
    onAuthRetry?: AuthRetryCallback;
    onAuthFailure?: AuthFailureCallback;
    fetchImpl?: AuthFetch;
    signal?: AbortSignal;
  } = {},
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchWithAuthRetry(`/api/listen-payment${path}`, {
      accessToken,
      getSession,
      onAuthRetry,
      onAuthFailure,
      fetchImpl,
      signal,
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") throw error;
    if (error instanceof AuthSessionError || (error as { reason?: string })?.reason === AUTH_SESSION_ERROR_REASON) {
      throw new PaymentRequestError((error as Error).message, {
        status: (error as { status?: number }).status as number,
        reason: AUTH_SESSION_ERROR_REASON,
      });
    }
    throw new PaymentRequestError(paymentCopy.network, { reason: "network_error" });
  }

  let data: Record<string, unknown> = {};
  try {
    data = await response.json();
  } catch {
    // 统一在下面转换成用户可理解的错误，避免显示原始服务器内容。
  }

  if (!response.ok) {
    throw new PaymentRequestError(String(data.error || paymentCopy.unavailable), {
      status: response.status,
      reason: data.reason,
    });
  }
  return data;
}

export function listenOrderFrom(data: Record<string, unknown>): ListenOrder | null {
  const order = data.order as Record<string, unknown> | undefined;
  if (!order || typeof order.orderId !== "string") return null;
  return {
    orderId: order.orderId,
    status: String(order.status ?? "created"),
    amountCents: Number(order.amountCents ?? 0),
    currency: String(order.currency ?? "CNY"),
    planKey: (order.planKey as string | null) ?? null,
    channel: (order.channel as ListenChannel | null) ?? null,
    expiresAt: (order.expiresAt as string | null) ?? null,
    matchNote: (order.matchNote as string | null) ?? null,
  };
}

export function formatPaymentAmount(amountCents: unknown, currency: string = "CNY"): string {
  if (!Number.isFinite(Number(amountCents))) return "—";
  return new Intl.NumberFormat(intlLocale(), {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(Number(amountCents) / 100);
}
