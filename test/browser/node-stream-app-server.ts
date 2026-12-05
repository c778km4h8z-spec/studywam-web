// Full application acceptance using synthetic auth and local model streams only.
import { createServer } from "vite";
const server = await createServer({
  cacheDir: "/tmp/studywam-node-stream-vite-cache",
  server: { host: "127.0.0.1", port: 5196, strictPort: true },
  plugins: [{ name: "node-stream-acceptance", enforce: "pre",
    transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/node-stream-app-bootstrap.ts"') },
    transform(_code, id) {
      const path = id.split("?")[0];
      if (path.endsWith("/src/auth/supabase.ts")) return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
      // Accelerate only this acceptance fixture's deadline; production is 60s.
      if (path.endsWith("/src/ai/streamDeadline.ts")) return _code.replace("STUDY_STREAM_IDLE_MS = 60_000", "STUDY_STREAM_IDLE_MS = 500");
      return null;
    },
  }],
});
await server.listen(); server.printUrls();
