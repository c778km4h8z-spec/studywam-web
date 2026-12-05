// Full StudyWAM application with a synthetic account and isolated local API responses.
import { createServer } from "vite";

export const WEB_SEARCH_ORIGIN = "http://127.0.0.1:5212";

export function createWebSearchAppServer() {
  return createServer({
    cacheDir: "/tmp/studywam-web-search-vite-cache",
    server: { host: "127.0.0.1", port: 5212, strictPort: true, hmr: false },
    plugins: [{
      name: "web-search-local-acceptance", enforce: "pre",
      transformIndexHtml: {
        order: "pre",
        handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/web-search-app-bootstrap.ts"'),
      },
      transform(code, id) {
        if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) {
          return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
        }
        if (id.split("?")[0].endsWith("/test/browser/a4-app-auth.ts")) {
          return code.replace('id: "notebooks-local-acceptance"', 'id: new URLSearchParams(location.search).get("owner") || "web-search-local-a"')
            .replace('created_at: "2026-09-01T00:00:00Z"', 'created_at: new Date().toISOString()');
        }
        return null;
      },
    }],
  });
}
