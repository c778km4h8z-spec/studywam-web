import { createServer } from "vite";
const server=await createServer({cacheDir:'node_modules/.vite-paper-utility',server:{host:'127.0.0.1',port:5197,strictPort:true},plugins:[{name:'paper-utility-auth',enforce:'pre',transform(_code,id){if(id.split('?')[0].endsWith('/src/auth/supabase.ts'))return 'export {supabase,isSupabaseConfigured,authRedirectUrl} from "/test/browser/notebooks-app-auth.ts";';return null;}}]});
await server.listen();server.printUrls();
