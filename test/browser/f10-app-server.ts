// Full application acceptance on isolated local origins; never starts a Worker or a model provider.
// Enabled: node --experimental-strip-types test/browser/f10-app-server.ts
// Disabled: F10_REVIEW_ENABLED=false node --experimental-strip-types test/browser/f10-app-server.ts
import { createServer } from "vite";

const enabled = process.env.F10_REVIEW_ENABLED !== "false";
const port = Number(process.env.F10_BROWSER_PORT || (enabled ? "5198" : "5199"));
if (port !== 5198 && port !== 5199) throw new Error("F10 acceptance requires an isolated fixture port");
const server = await createServer({
  cacheDir: `/tmp/studywam-f10-vite-${port}`,
  define: { "import.meta.env.VITE_REVIEW_CARDS_ENABLED": JSON.stringify(enabled ? "true" : "false") },
  server: { host: "127.0.0.1", port, strictPort: true },
  plugins: [{
    name: "f10-local-acceptance",
    enforce: "pre",
    transformIndexHtml: {
      order: "pre",
      handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/f10-app-bootstrap.ts"'),
    },
    transform(_code, id) {
      if (!id.split("?")[0].endsWith("/src/auth/supabase.ts")) return null;
      return `
        const user={id:"f10-local-acceptance",email:"f10-fixture@example.invalid",user_metadata:{learning_stage:"high"},app_metadata:{},aud:"authenticated",created_at:"2026-10-01T00:00:00Z"};
        const session={user,access_token:"local-fixture-not-a-credential",refresh_token:"local-only",expires_at:4102444800,expires_in:3600,token_type:"bearer"};
        export const isSupabaseConfigured=true;
        export const authRedirectUrl=()=>location.origin;
        export const supabase={auth:{getSession:async()=>({data:{session},error:null}),refreshSession:async()=>({data:{session},error:null}),getUser:async()=>({data:{user},error:null}),updateUser:async()=>({data:{user},error:null}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),signOut:async()=>({error:null})}};
      `;
    },
  }],
});
await server.listen();
server.printUrls();
