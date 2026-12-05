// Supabase SDK 只把网络错误和 5xx 当成可重试；刷新 token 时遇到 429 限流会被当成
// “会话已失效”而清掉本地登录。这里把刷新接口的 429 改写成 503，让 SDK 保留会话稍后重试。
export function createAuthRefreshSafeFetch(baseFetch: typeof fetch): typeof fetch {
  return async (input, init) => {
    const response = await baseFetch(input, init);
    if (response.status !== 429) return response;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    if (!/\/auth\/v1\/token\b/.test(url) || !/grant_type=refresh_token/.test(url)) return response;
    return new Response(null, { status: 503, statusText: "Rate limited" });
  };
}
