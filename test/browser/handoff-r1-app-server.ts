// Full application acceptance; no remote auth, production data, or real AI calls.
import { createServer } from "vite";
const server=await createServer({
  cacheDir:"/tmp/studywam-handoff-r1-vite-cache",
  server:{host:"127.0.0.1",port:5198,strictPort:true,watch:{ignored:["**/docs/verification/**"]}},
  plugins:[{name:"handoff-r1-acceptance",enforce:"pre",
    transformIndexHtml:{order:"pre",handler:html=>html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/,'src="/test/browser/handoff-r1-app-bootstrap.ts"')},
    transform(_code,id){if(id.split("?")[0].endsWith("/src/auth/supabase.ts"))return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/notebooks-app-auth.ts";';return null;},
  }],
});
await server.listen();server.printUrls();
