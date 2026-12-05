/**
 * 列出文件里写死的中文：`npm run i18n:list -- src/solve/SolvePage.tsx [更多文件或目录]`。
 * 传目录时递归列出其中的源码文件，只显示还有中文的文件。
 * 迁移时逐条判断：界面文案 → 进 src/copy（中英两份）；存储值 → 用 displayTerm 显示；AI 提示词 → 豁免表。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { listCjkLiterals } from "./cjkLiterals.ts";

function expand(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const child = join(path, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : expand(child);
    return /\.(tsx?|jsx?|mjs)$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [child] : [];
  });
}

for (const arg of process.argv.slice(2)) {
  const fromDirectory = statSync(arg).isDirectory();
  for (const file of expand(arg)) {
    const items = listCjkLiterals(readFileSync(file, "utf8"), file);
    if (fromDirectory && items.length === 0) continue;
    console.log(`# ${file} (${items.length})`);
    for (const item of items) console.log(`${String(item.line).padStart(5)} ${item.kind.padEnd(8)} ${item.text.replace(/\n/g, "\\n").slice(0, 160)}`);
  }
}
