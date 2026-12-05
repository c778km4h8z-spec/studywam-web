// Local full-application acceptance. No live identity, API or paid model is used.
import { createServer } from "vite";

const port = Number(process.env.DEMO_PORT || 5199);
const enabled = process.env.DEMO_DISABLED !== "true";
const server = await createServer({
  cacheDir: `/tmp/studywam-demo-vite-cache-${port}`,
  define: { "import.meta.env.VITE_AUTH_DEMO_ENABLED": JSON.stringify(String(enabled)) },
  server: { host: "127.0.0.1", port, strictPort: true },
  plugins: [{
    name: "demo-full-app-acceptance",
    enforce: "pre",
    transformIndexHtml: {
      order: "pre",
      handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/demo-app-bootstrap.ts"'),
    },
    transform(_code, id) {
      if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) {
        return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/demo-app-auth.ts";';
      }
      return null;
    },
  }],
});
await server.listen();
server.printUrls();
