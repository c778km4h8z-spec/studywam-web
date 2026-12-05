import { realpathSync } from 'node:fs';
import { createServer } from 'vite';
export const COMBINED_ORIGIN = 'http://127.0.0.1:5220';
export function createCombinedServer(port=5220) {
 return createServer({ root: process.cwd(), envDir: false,
  define: Object.fromEntries(['NOTEBOOK_STUDY','REVIEW_CARDS','AUTH_DEMO','HELP_CENTER','SELECTED_REPLY'].map(flag => [`import.meta.env.VITE_${flag}_ENABLED`, JSON.stringify('true')]).concat([
   ['import.meta.env.VITE_SUPABASE_URL', JSON.stringify('https://synthetic-acceptance.supabase.invalid')], ['import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY', JSON.stringify('sb_publishable_synthetic_not_a_credential')],
  ])), cacheDir: `/tmp/studywam-combined-browser/vite-cache-${port}`,
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false, fs: { allow: ['/workspace/math-study-companion-6', '/tmp/studywam-combined-browser', realpathSync('/workspace/math-study-companion-6/node_modules')] }, watch: { ignored: ['**/docs/verification/**'] } },
  plugins: [{ name: 'combined-isolated-full-app', enforce: 'pre', transformIndexHtml: { order: 'pre', handler: (html: string) => html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/combined-bootstrap.ts"') },
   transform(code: string, id: string) { const path = id.split('?')[0];
    if (path.endsWith('/src/auth/supabase.ts')) return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/combined-auth.ts";';
    if (path.endsWith('/src/cloud/useCloudSyncController.tsx')) return code.replace('(createCloudStudySync as any)({', '(createCloudStudySync as any)({ debounceMs: 50, retryBaseMs: 50, retryMaxMs: 100, pollMs: 0,').replace('const controller = controllerRef.current;', 'const controller = controllerRef.current; (window as any).combinedFixture.cloudController = controller;').replace('conversationRunnerRef.current = runner;', 'conversationRunnerRef.current = runner; (window as any).combinedFixture.conversationRunner = runner;');
    return null;
   },
  }],
 });
}
