import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// 线上 studywam-candidate 的开关和私有资料桶必须写在 wrangler.jsonc 里，
// 不能只靠 Workers Builds 部署命令的 --var 或生成脚本临时补上（2026-10-19 核对）。
test("wrangler.jsonc 写明线上在用的功能开关与书本资料桶", async () => {
  const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const expected: Record<string, string> = {
    WEB_SEARCH_ENABLED: "true",
    NOTEBOOK_STUDY_ENABLED: "true",
    CONVERSATION_SEARCH_METADATA_ENABLED: "true",
    STUDY_MCP_WIDGETS_ENABLED: "false",
    STUDY_MCP_LEARNING_WRITES_MODE: "off",
  };
  for (const [name, value] of Object.entries(expected)) {
    assert.match(source, new RegExp(`"${name}": "${value}"`), name);
  }
  assert.match(source, /"binding": "R2_NOTEBOOK_MATERIALS",\s*"bucket_name": "studywam-candidate-notebook-materials"/);
});

// 2026-10-22：Smart Placement 写在 wrangler.jsonc；线上部署用生成脚本整份复制配置并带 --keep-vars，
// 所以 placement 会随部署生效，而只在后台设置的开关（如 HISTORY_SEARCH_ENABLED、STUDY_RECORDS_STORE）不会被清掉。
test("wrangler.jsonc 打开 Smart Placement，生产配置生成脚本原样保留它和全部 vars", async () => {
  const { mkdtemp, copyFile, mkdir, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(source, /"placement": \{ "mode": "smart" \}/);
  const dir = await mkdtemp(join(tmpdir(), "wrangler-placement-"));
  try {
    const script = "docs/verification/combined-release-2026-10-14/build/generateProductionConfig.ts";
    await mkdir(join(dir, "docs/verification/combined-release-2026-10-14/build"), { recursive: true });
    await copyFile(new URL(`../${script}`, import.meta.url), join(dir, script));
    await copyFile(new URL("../wrangler.jsonc", import.meta.url), join(dir, "wrangler.jsonc"));
    execFileSync(process.execPath, ["--experimental-strip-types", script], { cwd: dir, stdio: "pipe" });
    const generated = JSON.parse(await readFile(join(dir, "wrangler.release.generated.json"), "utf8"));
    assert.deepEqual(generated.placement, { mode: "smart" });
    assert.equal(generated.vars.STUDY_TIMING_ENABLED, "1");
    assert.equal(generated.vars.HISTORY_SEARCH_ENABLED, undefined, "dashboard-only flags stay out of the file and survive via --keep-vars");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
