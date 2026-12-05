// Full main.tsx application, with local-only synthetic auth/API boundaries.
// Run: node --experimental-strip-types test/browser/notebooks-app-server.ts
import { createServer } from "vite";

const server = await createServer({
  server: { host: "127.0.0.1", port: 5197, strictPort: true },
  plugins: [{
    name: "a4-local-acceptance",
    enforce: "pre",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/a4-app-bootstrap.ts"');
      },
    },
    transform(_code, id) {
      if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) {
        return `export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";`;
      }
      return null;
    },
  }],
});
await server.listen();
server.printUrls();
