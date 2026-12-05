// Complete application, synthetic identity, local API only. No production switches.
import { createServer } from "vite";

export const NODE_EVALUATION_ORIGIN = "http://127.0.0.1:5209";

export function createNodeEvaluationAppServer() {
  return createServer({
    cacheDir: "/tmp/studywam-node-evaluation-vite-cache",
    server: { host: "127.0.0.1", port: 5209, strictPort: true, hmr: false },
    plugins: [{
      name: "node-evaluation-acceptance", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/node-evaluation-app-bootstrap.ts"') },
      transform(_code, id) {
        if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) {
          return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
        }
        return null;
      },
    }],
  });
}
