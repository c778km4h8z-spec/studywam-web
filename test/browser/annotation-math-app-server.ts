// Full application acceptance using synthetic auth and local model streams only.
import { createServer } from "vite";
const server = await createServer({
  cacheDir: "/tmp/studywam-annotation-math-vite-cache",
  server: { host: "127.0.0.1", port: 5195, strictPort: true },
  plugins: [{ name: "annotation-math-acceptance", enforce: "pre",
    transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/annotation-math-app-bootstrap.ts"') },
    transform(_code, id) {
      const path = id.split("?")[0];
      if (path.endsWith("/src/auth/supabase.ts")) return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
      return null;
    },
  }],
});
await server.listen(); server.printUrls();
