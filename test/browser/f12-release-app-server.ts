import { createServer } from "vite";
const server = await createServer({
  cacheDir: "/tmp/studywam-f12-release-vite-cache",
  server: { host: "127.0.0.1", port: 5197, strictPort: true },
  plugins: [{ name: "f12-release-local-acceptance", enforce: "pre",
    transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/f12-release-app-bootstrap.ts"') },
    transform(_code, id) {
      if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
      return null;
    },
  }],
});
await server.listen(); server.printUrls();
