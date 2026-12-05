// Real main.tsx, synthetic auth, isolated origin. Optional read-only 5CD baseline.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createServer } from "vite";

export const TEACHING_REPLY_5CD_ORIGIN = "http://127.0.0.1:5213";

export function createTeachingReply5cdAppServer(baselineSha?: string) {
  const baseline = new Map<string, string>();
  if (baselineSha) for (const path of ["shared/teachingReply.ts", "shared/studyAnswerText.ts", "shared/diagramMessage.ts", "src/ai/studyApi.ts", "src/solve/useSolveSession.ts", "src/chat/useChatThread.ts", "src/explain/useExplainSession.ts", "src/ui/DiagramCard.tsx", "src/ui/DiagramText.tsx", "src/ui/WorkingLineTranscript.tsx", "src/ui/workingLineModel.ts", "src/ui/bounceMessageContext.ts"]) {
    baseline.set(path, execFileSync("git", ["show", `${baselineSha}:${path}`], { encoding: "utf8" }));
  }
  return createServer({
    envFile: false,
    define: { "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://synthetic-acceptance.supabase.invalid"),
      "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_synthetic_acceptance_not_a_credential") },
    cacheDir: `/tmp/studywam-teaching-reply-5cd-vite-cache${baselineSha ? "-baseline" : ""}`,
    server: { host: "127.0.0.1", port: 5213, strictPort: true, hmr: false,
      fs: { allow: [process.cwd(), realpathSync("node_modules")] } },
    plugins: [{
      name: "teaching-reply-5cd-acceptance", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/teaching-reply-5cd-app-bootstrap.ts"') },
      transform(_code, id) {
        const path = id.split("?")[0];
        if (path.endsWith("/src/auth/supabase.ts")) return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
        for (const [source, code] of baseline) if (path.endsWith(`/${source}`)) return code;
        return null;
      },
    }],
  });
}
