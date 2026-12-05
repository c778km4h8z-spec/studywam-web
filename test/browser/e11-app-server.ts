// Full main.tsx application, with local-only synthetic auth/API boundaries.
// Run: node --experimental-strip-types test/browser/notebooks-app-server.ts
import { createServer } from "vite";

const server = await createServer({
  cacheDir: "/tmp/studywam-e11-vite-cache",
  server: { host: "127.0.0.1", port: 5197, strictPort: true },
  plugins: [{
    name: "e11-local-acceptance",
    enforce: "pre",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/a4-app-bootstrap.ts"');
      },
    },
    transform(_code, id) {
      if (id.split("?")[0].endsWith("/test/browser/a4-app-auth.ts")) {
        const token = "fixture." + Buffer.from(JSON.stringify({ sub: "notebooks-local-acceptance" })).toString("base64url") + ".invalid";
        return _code.replace("local-fixture-not-a-credential", token);
      }
      if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) {
        return `export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";`;
      }
      return null;
    },
  }],
});
await server.listen();
server.printUrls();
