import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import "./support-dom.ts";

// 回归：云端构建环境带着真实的 Supabase 前端配置。测试里的 Vite SSR 必须当作未配置，
// 否则 JSDOM 下会创建真的 Supabase 客户端，自动刷新定时器让测试进程永远不退出（#107 之后的构建卡死）。
test("test Vite servers never create a real Supabase client even when the build environment configures one", async () => {
  const previous = { url: process.env.VITE_SUPABASE_URL, key: process.env.VITE_SUPABASE_PUBLISHABLE_KEY };
  process.env.VITE_SUPABASE_URL = "https://synthetic-build-env.supabase.invalid";
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_synthetic_not_a_credential";
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  try {
    const { isSupabaseConfigured, supabase } = await vite.ssrLoadModule("/src/auth/supabase.ts");
    assert.equal(isSupabaseConfigured, false);
    assert.equal(supabase, null);
  } finally {
    await vite.close();
    for (const [name, value] of [["VITE_SUPABASE_URL", previous.url], ["VITE_SUPABASE_PUBLISHABLE_KEY", previous.key]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
});
