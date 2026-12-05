import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { countCjkLiterals, scanCjkLiterals } from "../scripts/i18n/cjkLiterals.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const baseline = JSON.parse(readFileSync(new URL("./fixtures/cjk-literal-baseline.json", import.meta.url), "utf8")) as {
  total: number;
  files: Record<string, number>;
};

const HOW_TO_FIX = [
  "界面文案请放进 src/copy/<功能>.ts（服务端提示放 shared/copy/），中文、英文两份一起写，见 AGENTS.md「界面文案」。",
  "AI 提示词或管理员页面：在 scripts/i18n/cjkLiterals.ts 的 EXEMPT_FILES 里登记并写明理由。",
].join("\n");

test("代码里写死的中文字符串只减不增（新文案必须中英两份写进 copy 模块）", () => {
  const current = scanCjkLiterals(root);
  const grown = Object.entries(current)
    .filter(([file, count]) => count > (baseline.files[file] ?? 0))
    .map(([file, count]) => `${file}: ${baseline.files[file] ?? 0} → ${count}`);
  assert.deepEqual(grown, [], `这些文件新增了写死的中文：\n${grown.join("\n")}\n\n${HOW_TO_FIX}`);
});

test("中文减少后同步收紧基线，防止以后再涨回去", () => {
  const current = scanCjkLiterals(root);
  const shrunk = Object.entries(baseline.files)
    .filter(([file, count]) => (current[file] ?? 0) < count)
    .map(([file, count]) => `${file}: ${count} → ${current[file] ?? 0}`);
  assert.deepEqual(shrunk, [], `这些文件的中文已经减少，请运行 npm run i18n:baseline 锁定：\n${shrunk.join("\n")}`);
});

test("扫描只算字符串与 JSX 文字，不算注释；模板字符串算一处", () => {
  const source = [
    "// 注释里的中文不算",
    "/* 块注释也不算 */",
    'const a = "中文";',
    "const b = `共 ${1} 道`;",
    'const c = "english";',
  ].join("\n");
  assert.equal(countCjkLiterals(source, "sample.ts"), 2);
  assert.equal(countCjkLiterals("export const A = () => <p title=\"标题\">正文</p>;", "sample.tsx"), 2);
});
