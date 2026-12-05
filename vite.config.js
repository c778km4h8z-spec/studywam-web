import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { transform } from "esbuild";
import { pwaRecoveryPlugin } from "./scripts/pwaRecoveryPlugin.ts";
import { frontendAuthBuildGuard } from "./scripts/frontendAuthBuildGuard.ts";

/*
  W01 反向验证用的开发态插件（mutation check）。

  只服务一个请求：虚拟模块 `virtual:w01-conversation-scroll-no-follow`。
  它把 ConversationScroll 的源码读进来、**在内存里**注掉"观测内容高度"那一行，
  再交给浏览器执行 —— 用来证明"停在最底会跟随"确实来自应用代码，
  而不是浏览器原生 scroll anchoring 顺手修的。
  磁盘上的产品文件一个字节都不动。

  维护约定：
    · 只在 dev 生效（apply: "serve"），生产构建不引入，也不进产物
    · 只认这一个 id，别的请求一律放行
    · 目标那一行找不到就**直接报错**，不静默降级 —— 静默降级会让反向验证
      变成一次"什么都没改"的假通过
*/
const MUTATION_MODULE_ID = "virtual:w01-conversation-scroll-no-follow";
const RESOLVED_MUTATION_ID = "\0" + MUTATION_MODULE_ID;
const FOLLOW_OBSERVE_LINE = "observer.observe(contentRef.current ?? element);";

function conversationScrollMutationPlugin() {
  return {
    name: "w01-conversation-scroll-mutation",
    apply: "serve",
    resolveId(id) {
      if (id === MUTATION_MODULE_ID) return RESOLVED_MUTATION_ID;
      return null;
    },
    async load(id) {
      if (id !== RESOLVED_MUTATION_ID) return null;

      const sourcePath = new URL("./src/ui/ConversationScroll.tsx", import.meta.url);
      const { readFile } = await import("node:fs/promises");
      const source = await readFile(sourcePath, "utf8");

      if (!source.includes(FOLLOW_OBSERVE_LINE)) {
        throw new Error(
          `[w01 反向验证] 在 ConversationScroll.tsx 里找不到要停用的那一行：${FOLLOW_OBSERVE_LINE}` +
            "。产品代码改过之后必须同步更新这个变异目标，否则反向验证会变成假通过。",
        );
      }

      const mutated = source.replace(
        FOLLOW_OBSERVE_LINE,
        "/* W01 反向验证：内容观测已停用 */",
      );

      /*
        只转译，不改写导入。
        jsx-runtime 这类**包名**留给 Vite 的 import 分析去处理：它会带上自己
        需要的东西（例如 `?v=` 版本查询、CJS 互操作包装）。曾经这里手工把
        包名换成 `/node_modules/.vite/deps/...`，结果 react 是 CJS，浏览器里
        报 "does not provide an export named 'jsx'" —— 手工拼 dep 路径不靠谱。

        唯一的例外是那个相对导入：这个模块是虚拟的、没有真实文件位置，
        `./conversationScroll.ts` 解析不出来，必须换成站点绝对路径。
      */
      const compiled = await transform(mutated, {
        loader: "tsx",
        format: "esm",
        jsx: "automatic",
        target: "es2022",
      });

      const code = compiled.code.replace(
        /(["'])\.\/conversationScroll\.ts\1/g,
        '"/src/ui/conversationScroll.ts"',
      );

      /*
        盖一个可见的戳：反向验证跑之前要能一眼确认"变异真的注入了"。
        没有戳就说明拿到的是缓存或被别的插件接管的产物 —— 那种情况下
        页面即使"不跟随"也不能算反向验证通过。
      */
      const stamp = "/* W01 反向验证：内容观测已停用 */";
      return `${stamp}\nexport const __w01MutationStamped = true;\n${code}`;
    },
  };
}

/*
  node --test 的子进程（NODE_TEST_CONTEXT）里，几十个测试文件各自起 Vite 服务器做 SSR 渲染，
  并发 4 个。它们原本共用 node_modules/.vite/deps：干净环境（云端构建）第一次跑时会同时预构建依赖，
  互相删改同一个目录，报 ENOTEMPTY 让整个测试文件崩掉。SSR 不需要浏览器端的依赖预构建，
  所以测试里关掉依赖发现、按进程分开缓存目录，并关掉 HMR 和它的 WebSocket（否则抢同一个 24678 端口）。

  另外，云端构建环境里配置了真实的 VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY（生产构建要用）。
  测试里 SSR 加载到 src/auth/supabase.ts 时，如果读到它们，就会在 JSDOM 的"浏览器"里真的创建
  Supabase 客户端，自动刷新登录的定时器一直挂着，测试跑完进程也不退出，整个构建卡到看门狗或超时。
  测试一律当作"未配置 Supabase"，需要假配置的测试自己在 inline config 里 define 覆盖。
*/
const inNodeTest = Boolean(process.env.NODE_TEST_CONTEXT);
const testIsolation = inNodeTest
  ? {
      cacheDir: `node_modules/.vite-test/${process.pid}`,
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { hmr: false, ws: false },
      define: {
        "import.meta.env.VITE_SUPABASE_URL": JSON.stringify(""),
        "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify(""),
      },
    }
  : {};

export default defineConfig({
  ...testIsolation,
  plugins: [
    frontendAuthBuildGuard(),
    pwaRecoveryPlugin(),
    react(),
    conversationScrollMutationPlugin(),
    VitePWA({
      // Register in the early bootstrap. New workers activate immediately;
      // existing pages retain their controller until navigation or recovery.
      registerType: "autoUpdate",
      injectRegister: false,
      manifest: false,
      includeAssets: [
        "favicon-16.png",
        "favicon-32.png",
        "icon-180.png",
        "apple-touch-icon-180.png",
        "icon-192.png",
        "icon-512.png",
        "icon-512-maskable.png",
        "studywam-icon-warm.svg",
        "studywam-icon-warm-maskable.svg",
        "studywam-wordmark.svg",
        "studywam-tab-icons.svg",
      ],
      workbox: {
        // Only build assets enter precache. There are deliberately no
        // runtime caching routes, so API and Supabase responses always use network.
        globPatterns: ["**/*.{js,css,html,woff,woff2,ttf,otf}"],
        // 站酷快乐体按 unicode-range 切成 80 多片，浏览器只下载页面用到的字；
        // 预缓存会在安装时把全部分片（约 2.6 MB）拉下来，抵消分片的意义。
        // 这些文件名带内容哈希，交给浏览器 HTTP 缓存即可。Kalam 只留 woff2。
        globIgnores: [
          "**/zcool-kuaile-*", "**/kalam-*.woff",
          // Load PDF resources only after the student opens a PDF.
          "**/pdf-*.js", "**/pdf.worker*.{js,mjs}", "**/pdfResourceUrls-*.js",
          "**/LiberationSans-*.ttf", "**/*_nowasm_fallback-*.js", "**/quickjs-eval-*.js",
          // 法律页每次从网络读取，避免服务工作者把旧正文留在预缓存里。
          "privacy.html", "terms.html",
          // /eotns 是独立的静态论文讲解页，不进预缓存。
          "eotns/**",
        ],
        runtimeCaching: [],
        skipWaiting: true,
        clientsClaim: false,
        // 服务工作者不得接管 /api/* document 导航（含 Notion OAuth callback /api/notion/callback）。
        // ChatGPT MCP OAuth 端点与 /.well-known/ 元数据也必须交给服务端。
        // /privacy、/terms 是 public 里的静态 HTML。服务工作者不能把它们换成 SPA 外壳。
        navigateFallbackDenylist: [
          /^\/api\//,
          /^\/oauth\//,
          /^\/\.well-known\//,
          /^\/\.netlify\/functions\//,
          /^\/privacy(?:\.html)?(?:[/?]|$)/,
          /^\/terms(?:\.html)?(?:[/?]|$)/,
          /^\/eotns(?:[/?]|$)/,
        ],
      },
    }),
  ],
});
