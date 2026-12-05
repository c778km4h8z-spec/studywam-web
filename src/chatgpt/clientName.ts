/**
 * 授权页显示的客户端名称。只用于展示：真正的客户端校验在服务端（cloudflare/api/mcp/oauth.ts）。
 * 不认识的客户端原样显示 client_id，不猜名字。
 */
export function mcpClientName(clientId: string | null): string {
  const id = String(clientId || "").trim();
  if (/^https:\/\/chatgpt\.com\//.test(id)) return "ChatGPT";
  if (/claude/i.test(id)) return "Claude";
  return id;
}
