// Full application with synthetic auth, isolated origin, and no production config.
import { createServer } from "vite";

export const ON_DEMAND_DIAGRAMS_ORIGIN = "http://127.0.0.1:5210";

export function createOnDemandDiagramsAppServer() {
  return createServer({
    cacheDir: "/tmp/studywam-on-demand-diagrams-vite-cache",
    server: { host: "127.0.0.1", port: 5210, strictPort: true, hmr: false },
    plugins: [{
      name: "on-demand-diagrams-acceptance", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/on-demand-diagrams-app-bootstrap.ts"') },
      transform(_code, id) {
        if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) {
          return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
        }
        return null;
      },
    }],
  });
}
