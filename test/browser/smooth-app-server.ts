/**
 * Smoothness acceptance fixture server (docs/SMOOTHNESS_PLAN.md S0).
 * Swaps the app entry for smooth-app-bootstrap.ts and Supabase for the synthetic identity. Local only, no outside requests.
 *
 *   node --experimental-strip-types test/browser/smooth-app-server.ts dev       # Vite dev server on 127.0.0.1:5290
 *   node --experimental-strip-types test/browser/smooth-app-server.ts build     # production build into <tmpdir>/studywam-smooth-dist
 *   node --experimental-strip-types test/browser/smooth-app-server.ts preview   # vite preview of that build on 127.0.0.1:5291
 *
 * Numbers should be taken from the production build (build + preview). Env: SMOOTH_DIST (output dir), SMOOTH_PORT (override port).
 */
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, createServer, preview } from "vite";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const dist = process.env.SMOOTH_DIST || join(tmpdir(), "studywam-smooth-dist");
const cacheDir = join(tmpdir(), "studywam-smooth-vite-cache");
const bootstrap = join(root, "test/browser/smooth-app-bootstrap.ts");
const mode = process.argv[2];
const SUPABASE_STUB = 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/notebooks-app-auth.ts";';
const ENTRY = /src="\/src\/main\.tsx(?:\?[^"]*)?"/;

const devPlugin = {
  name: "smooth-fixture", enforce: "pre" as const,
  transformIndexHtml: { order: "pre" as const, handler: (html: string) => html.replace(ENTRY, 'src="/test/browser/smooth-app-bootstrap.ts"') },
  transform(_code: string, id: string) { return id.split("?")[0].endsWith("/src/auth/supabase.ts") ? SUPABASE_STUB : null; },
};
const buildPlugin = {
  name: "smooth-fixture", enforce: "pre" as const,
  transformIndexHtml: { order: "pre" as const, handler: (html: string) => html.replace(ENTRY, 'src="/__smooth_bootstrap.ts"') },
  resolveId(id: string) { return id === "/__smooth_bootstrap.ts" ? bootstrap : null; },
  transform(_code: string, id: string) { return id.split("?")[0].endsWith("/src/auth/supabase.ts") ? SUPABASE_STUB : null; },
};

if (mode === "dev") {
  const server = await createServer({
    root, cacheDir,
    server: { host: "127.0.0.1", port: Number(process.env.SMOOTH_PORT || 5290), strictPort: true,
      // Shared dependencies can be symlinked outside this worktree (including font assets).
      fs: { allow: [root, realpathSync(join(root, "node_modules"))] },
    },
    plugins: [devPlugin],
  });
  await server.listen(); server.printUrls();
} else if (mode === "build") {
  // Obviously fake placeholders so the bundle passes its config checks; the synthetic identity never contacts them.
  process.env.VITE_SUPABASE_URL ||= "http://127.0.0.1:9";
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||= "local-fixture-not-a-key";
  await build({ root, cacheDir, plugins: [buildPlugin], build: { outDir: dist, emptyOutDir: true }, logLevel: "warn" });
  console.log(`built ${dist}`);
} else if (mode === "preview") {
  const server = await preview({
    root, build: { outDir: dist },
    preview: { host: "127.0.0.1", port: Number(process.env.SMOOTH_PORT || 5291), strictPort: true },
  });
  server.printUrls();
} else {
  console.error("usage: smooth-app-server.ts dev | build | preview");
  process.exit(2);
}
