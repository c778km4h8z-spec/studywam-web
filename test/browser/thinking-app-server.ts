// 思考进度验收（docs/THINKING_PROGRESS_PLAN.md）：完整 main.tsx 应用 + 本地假账号 + 会先「思考」的假回答流。
// Run: node --experimental-strip-types test/browser/thinking-app-server.ts
import { createServer } from "vite";

const server = await createServer({
  cacheDir: "/tmp/studywam-thinking-vite-cache",
  server: { host: "127.0.0.1", port: 5198, strictPort: true },
  plugins: [{
    name: "thinking-local-acceptance",
    enforce: "pre",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/thinking-app-bootstrap.ts"');
      },
    },
    transform(code, id) {
      if (id.split("?")[0].endsWith("/test/browser/a4-app-auth.ts")) {
        const token = "fixture." + Buffer.from(JSON.stringify({ sub: "thinking-local-acceptance" })).toString("base64url") + ".invalid";
        return code.replace("local-fixture-not-a-credential", token);
      }
      if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) {
        // 带 ?signedout 时进入未登录的注册页（模拟账号服务），平时仍是已登录的假账号。
        return `export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/account-fixes-auth.ts";`;
      }
      return null;
    },
  }],
});
await server.listen();
server.printUrls();
