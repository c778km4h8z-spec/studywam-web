import { realpathSync } from "node:fs";
import { createServer } from "vite";
export const CLOUD_SYNC_FIX_ORIGIN = "http://127.0.0.1:5198";
export function createCloudSyncFixServer() {
  return createServer({
    envFile: false,
    cacheDir: "/tmp/studywam-cloud-sync-fix-vite-cache",
    server: { host: "127.0.0.1", port: 5198, strictPort: true, hmr: false, fs: { allow: [process.cwd(), realpathSync("node_modules")] } },
    plugins: [{ name: "cloud-sync-fix-local-acceptance", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: (html) => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/cloud-sync-fix-app-bootstrap.ts"') },
      transform(code, id) {
        const path = id.split("?")[0];
        if (path.endsWith("/src/auth/supabase.ts")) return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/notebooks-app-auth.ts";';
        if (path.endsWith("/src/cloud/useCloudSyncController.tsx")) return code
          .replace("(createCloudStudySync as any)({", "(createCloudStudySync as any)({ debounceMs: 50, retryBaseMs: 40, retryMaxMs: 80, pollMs: 0,")
          .replace("const controller = controllerRef.current;", "const controller = controllerRef.current; (window as any).cloudSyncFixFixture.controller = controller;");
        return null;
      },
    }],
  });
}
