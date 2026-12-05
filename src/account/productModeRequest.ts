import {
  AUTH_SESSION_ERROR_REASON,
  AUTH_SESSION_MESSAGE,
  AuthSessionError,
  type AuthSessionGetter,
  type AuthFailureCallback,
  fetchWithAuthRetry,
} from "../auth/sessionRequest.ts";
import {
  type ProductMode,
  type PublicProductModeState,
} from "../../shared/productMode.ts";
import { accountCopy } from "../copy/account.ts";

interface ProductModeRequestOptions {
  accessToken?: string;
  getSession?: AuthSessionGetter;
  onAuthRetry?: () => void;
  onAuthFailure?: AuthFailureCallback;
  signal?: AbortSignal;
}

interface ProductModeResponse extends PublicProductModeState {
  ok: true;
  isAdmin: true;
}

export class ProductModeRequestError extends Error {
  readonly status: number;
  readonly reason: string;

  constructor(message: string, { status = 0, reason = "request_failed" } = {}) {
    super(message);
    this.name = "ProductModeRequestError";
    this.status = status;
    this.reason = reason;
  }
}

export async function productModeRequest(
  action: "getAdminState" | "setProductMode",
  payload: { mode?: ProductMode } = {},
  {
    accessToken = "",
    getSession,
    onAuthRetry,
    onAuthFailure,
    signal,
  }: ProductModeRequestOptions = {}
): Promise<ProductModeResponse> {
  let response: Response;
  try {
    response = await fetchWithAuthRetry("/api/app-settings", {
      accessToken,
      getSession,
      onAuthRetry,
      onAuthFailure,
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...payload }),
    });
  } catch (cause) {
    if ((cause as { name?: string })?.name === "AbortError") throw cause;
    if (cause instanceof AuthSessionError) {
      throw new ProductModeRequestError(AUTH_SESSION_MESSAGE, {
        status: cause.status,
        reason: AUTH_SESSION_ERROR_REASON,
      });
    }
    throw new ProductModeRequestError(accountCopy.modeNetwork, {
      reason: "network_error",
    });
  }

  let data: Partial<ProductModeResponse> & { error?: string; reason?: string } = {};
  try {
    data = await response.json();
  } catch {
    // 交给下面的统一错误分支处理。
  }

  if (!response.ok) {
    throw new ProductModeRequestError(data.error || accountCopy.modeUnavailable, {
      status: response.status,
      reason: data.reason,
    });
  }
  return data as ProductModeResponse;
}
