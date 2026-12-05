/** Provenance describes tool-submitted bytes, never a verified ChatGPT transcript. */
export const SUBMISSION_NOTICE = "本轮提交内容已保存";
export const SUBMISSION_DETAILS = "原样保存的是工具实际提交的用户文字和教学正文。用户文字由当前 ChatGPT 转交，未经平台原始事件核验；教学正文的最终展示是否一致未独立核验。保存不表示已展示，也不覆盖未调用工具的消息。";
// scope/resource are optional in the existing server contract, including root fallback links.
const OAUTH_AUTHORIZATION_KEYS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state"] as const;
/** Existing supported scopes; display and authorization must use the same default. */
export const MCP_SCOPES = ["study:read", "study:write"] as const;
export function requestedMcpScopes(params: URLSearchParams): readonly string[] {
  return params.has("scope") ? (params.get("scope") || "").split(" ") : MCP_SCOPES;
}

export function isChatgptOAuthAuthorizationRequest(pathname: string, params: URLSearchParams) {
  if (pathname === "/oauth/authorize") return true;
  if (pathname !== "/") return false;
  return OAUTH_AUTHORIZATION_KEYS.every(key => params.has(key))
    && params.get("response_type") === "code"
    && params.get("code_challenge_method") === "S256";
}
export type ChatgptSubmission = {
  source: "chatgpt";
  operationId: string;
  inputHash: string;
  savedRevision: number;
  provenance: "model_submitted";
  displayVerification: "not_verified";
};
export function isChatgptSubmission(value: unknown): value is ChatgptSubmission {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return Object.keys(s).sort().join(",") === "displayVerification,inputHash,operationId,provenance,savedRevision,source"
    && s.source === "chatgpt" && s.provenance === "model_submitted" && s.displayVerification === "not_verified"
    && typeof s.operationId === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(s.operationId)
    && typeof s.inputHash === "string" && /^[a-f0-9]{64}$/.test(s.inputHash)
    && Number.isSafeInteger(s.savedRevision) && Number(s.savedRevision) > 0;
}
