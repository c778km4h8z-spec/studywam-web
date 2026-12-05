// Full current application shell with a strictly local, synthetic MCP Apps host.
// Run: node --experimental-strip-types test/browser/t4-widgets-app-server.ts
import { createServer } from 'vite';

const server = await createServer({
  // Evidence uses a fixed generated resource; builds must not hot-reload its sandbox mid-check.
  server: { host: '127.0.0.1', port: 5197, strictPort: true, hmr: false, ws: false },
  plugins: [{
    name: 't4-local-widget-acceptance',
    enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use('/__t4-host', (_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local T4 MCP Apps host</title></head><body><script type="module" src="/test/browser/t4-host.ts"></script></body></html>');
      });
    },
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html.replace(/src="\/src\/main\.tsx(?:\?[^\"]*)?"/, 'src="/test/browser/t4-widgets-app-bootstrap.ts"');
      },
    },
    transform(_code, id) {
      if (id.split('?')[0].endsWith('/src/auth/supabase.ts')) {
        return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
      }
      return null;
    },
  }],
});
await server.listen();
server.printUrls();
