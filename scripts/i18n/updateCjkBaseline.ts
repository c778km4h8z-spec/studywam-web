/**
 * 重新生成「写死的中文字符串」基线：`npm run i18n:baseline`。
 * 只在把中文迁进 src/copy/ 之后运行，用来锁定进度；不要为了让新增的中文通过检查而运行它。
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { scanCjkLiterals } from "./cjkLiterals.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const counts = scanCjkLiterals(root);
const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
writeFileSync(
  new URL("../../test/fixtures/cjk-literal-baseline.json", import.meta.url),
  `${JSON.stringify({ total, files: counts }, null, 2)}\n`,
);
console.log(`cjk literal baseline: ${total} in ${Object.keys(counts).length} files`);
