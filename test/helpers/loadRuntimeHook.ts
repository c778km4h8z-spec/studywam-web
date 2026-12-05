import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** Load the real hook, replacing only named I/O exports, never its function body. */
export async function loadRuntimeHook<T>(relative: string, mocks: Record<string, Record<string, unknown>>) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const target = resolve(root, relative);
  const key = `__runtimeHookTest_${crypto.randomUUID()}`;
  const registry = globalThis as unknown as Record<string, unknown>;
  const virtual = new Map(Object.keys(mocks).map(path => [resolve(root, path), path]));
  const cacheDir = await mkdtemp(resolve(tmpdir(), "studywam-hook-test-"));
  registry[key] = mocks;
  let vite: Awaited<ReturnType<typeof createServer>> | undefined;
  let closing: Promise<void> | undefined;
  const close = () => closing ||= (async () => {
    try { await vite?.close(); }
    finally { delete registry[key]; await rm(cacheDir, { recursive: true, force: true }); }
  })();
  try {
    vite = await createServer({
    // A hook test needs SSR transforms, not the application's PWA plugins,
    // file watcher or concurrent discovery in the shared browser cache.
    root, configFile: false, envFile: false, cacheDir,
    server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent",
    optimizeDeps: { noDiscovery: true, include: [] },
    define: { "import.meta.env.VITE_SUPABASE_URL": '""', "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": '""' },
    plugins: [react(), {
      name: "runtime-hook-io-fixtures",
      enforce: "pre",
      resolveId(source, importer) {
        if (importer !== target || !source.startsWith(".")) return;
        const path = virtual.get(resolve(dirname(importer), source));
        if (path) return `\0runtime-hook:${path}`;
      },
      load(id) {
        if (!id.startsWith("\0runtime-hook:")) return;
        const path = id.slice("\0runtime-hook:".length);
        const exports = Object.keys(mocks[path]).map(name => `export const ${name} = globalThis[${JSON.stringify(key)}][${JSON.stringify(path)}][${JSON.stringify(name)}];`).join("\n");
        return `export * from ${JSON.stringify(resolve(root, path))};\n${exports}`;
      },
    }],
    });
    const module = await vite.ssrLoadModule(target) as { default: T };
    return { hook: module.default, close };
  } catch (error) { await close(); throw error; }
}
