import { readFile, readdir } from "node:fs/promises";
import { createTestD1 } from "./support-d1.ts";

/** F22 Notion 测试夹具：带 0017 的 D1，加一个可编排的假 Notion（元数据、注册、换码、刷新、撤销）。 */

export const A = "11111111-1111-4111-8111-111111111111";
export const B = "22222222-2222-4222-8222-222222222222";
/** 32 个 0x07 字节的 base64。 */
export const TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");

const MIGRATIONS = ["0002_study_records", "0003_notebook_study_settings", "0004_study_conversations", "0005_study_mcp",
  "0006_notebook_materials", "0007_notebook_material_recognition", "0008_study_domain_lifecycle", "0017_notion_connections", "0018_notion_export_throttle", "0019_notion_operations"];

export async function notionD1() {
  const d1 = createTestD1();
  for (const name of MIGRATIONS) d1.sqlite.exec(await readFile(new URL(`../d1/${name}.sql`, import.meta.url), "utf8"));
  return d1;
}

export interface FakeCall { url: string; method: string; body: string; headers: Record<string, string> }

export const AUTH_SERVER = "https://auth.notion.test";
export const RESOURCE_URL = "https://mcp.notion.test/.well-known/oauth-protected-resource";

/**
 * 假 Notion。tokenResponses 按顺序给出每次 /token 的结果；delayTokenMs 让刷新慢一点，用来制造并发。
 * 每个 token 请求都记在 calls 里。
 */
export function fakeNotion(options: {
  tokenResponses?: Array<Response | (() => Response)>;
  delayTokenMs?: number;
  registrationStatus?: number;
} = {}) {
  const calls: FakeCall[] = [];
  const queue = [...(options.tokenResponses ?? [])];
  let registrations = 0;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ url, method: init?.method ?? "GET", body: String(init?.body ?? ""), headers });
    if (url === RESOURCE_URL) return json({ resource: "https://mcp.notion.test/mcp", authorization_servers: [AUTH_SERVER] });
    if (url === `${AUTH_SERVER}/.well-known/oauth-authorization-server`) {
      return json({
        issuer: AUTH_SERVER, authorization_endpoint: `${AUTH_SERVER}/authorize`, token_endpoint: `${AUTH_SERVER}/token`,
        registration_endpoint: `${AUTH_SERVER}/register`, revocation_endpoint: `${AUTH_SERVER}/revoke`, code_challenge_methods_supported: ["S256"],
      });
    }
    if (url === `${AUTH_SERVER}/register`) {
      registrations += 1;
      return options.registrationStatus ? json({ error: "nope" }, options.registrationStatus) : json({ client_id: `client-${registrations}` }, 201);
    }
    if (url === `${AUTH_SERVER}/token`) {
      if (options.delayTokenMs) await new Promise(resolve => setTimeout(resolve, options.delayTokenMs));
      const next = queue.shift();
      if (!next) return json({ error: "server_error" }, 500);
      return typeof next === "function" ? next() : next;
    }
    if (url === `${AUTH_SERVER}/revoke`) return new Response(null, { status: 200 });
    return json({ error: "unexpected", url }, 404);
  };
  return { fetch: fetchImpl, calls, tokenCalls: () => calls.filter(call => call.url === `${AUTH_SERVER}/token`), registrations: () => registrations };
}

export const tokenBody = (extra: Record<string, unknown> = {}) => new Response(JSON.stringify({
  access_token: "access-1", refresh_token: "refresh-1", expires_in: 28_800, token_type: "bearer",
  workspace_id: "ws-1", workspace_name: "Test Workspace", owner: { user: { id: "notion-user-1" } }, ...extra,
}), { status: 200, headers: { "Content-Type": "application/json" } });

export const invalidGrant = () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "Content-Type": "application/json" } });

/** 全部迁移（0001 到 0016，可选再加 0017）：账号注销和封禁清理走的是完整的学习数据库。 */
export async function fullD1(options: { notion: boolean }) {
  const d1 = createTestD1();
  const files = (await readdir(new URL("../d1/", import.meta.url))).filter(name => name.endsWith(".sql")).sort()
    .filter(name => options.notion || !/^001[789]/.test(name));
  for (const name of files) d1.sqlite.exec(await readFile(new URL(`../d1/${name}`, import.meta.url), "utf8"));
  return d1;
}
