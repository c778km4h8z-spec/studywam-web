/** Real application with synthetic auth/API responses; never reads local credentials. */
import { realpathSync } from "node:fs";
import { createServer } from "vite";

// Reuse the existing teaching-reply bootstrap's explicitly isolated origin.
export const SELECTED_REPLY_ORIGIN = "http://127.0.0.1:5213";

export function createSelectedReplyAppServer(enabled = true) {
  return createServer({
    envFile: false,
    define: {
      "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://synthetic-acceptance.supabase.invalid"),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_synthetic_acceptance_not_a_credential"),
      "import.meta.env.VITE_SELECTED_REPLY_ENABLED": JSON.stringify(enabled ? "true" : "false"),
    },
    cacheDir: `/tmp/studywam-selected-reply-vite-cache-${enabled ? "on" : "off"}`,
    server: { host: "127.0.0.1", port: 5213, strictPort: true, hmr: false,
      fs: { allow: [process.cwd(), realpathSync("node_modules")] } },
    plugins: [{
      name: "selected-reply-acceptance", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/selected-reply-app-bootstrap.ts"') },
      transform(_code, id) {
        if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) {
          return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
        }
        return null;
      },
    }],
  });
}
