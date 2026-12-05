// Real main.tsx, synthetic auth, isolated origin. Optional read-only 5A baseline.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createServer } from "vite";

export const TEACHING_REPLY_5B_ORIGIN = "http://127.0.0.1:5212";

export function createTeachingReply5bAppServer(baselineSha?: string) {
  const baseline = new Map<string, string>();
  if (baselineSha) for (const path of ["src/ai/studyApi.ts", "src/solve/useSolveSession.ts"]) {
    baseline.set(path, execFileSync("git", ["show", `${baselineSha}:${path}`], { encoding: "utf8" }));
  }
  return createServer({
    cacheDir: `/tmp/studywam-teaching-reply-5b-vite-cache${baselineSha ? "-baseline" : ""}`,
    server: { host: "127.0.0.1", port: 5212, strictPort: true, hmr: false,
      fs: { allow: [process.cwd(), realpathSync("node_modules")] } },
    plugins: [{
      name: "teaching-reply-5b-acceptance", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/teaching-reply-5b-app-bootstrap.ts"') },
      transform(_code, id) {
        const path = id.split("?")[0];
        if (path.endsWith("/src/auth/supabase.ts")) return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
        for (const [source, code] of baseline) if (path.endsWith(`/${source}`)) return code;
        return null;
      },
    }],
  });
}
