import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// 老师流式出字时，`:root` / `html` / `body` / `.msc-app` / `.msc-page` 这类大祖先上的 `:has(...)` 会让整棵树的样式失效重算
// （实测样式重算 2530 → 370 毫秒）。状态改由 React 写成 <html> 上的属性（src/app/rootFlags.ts），CSS 用属性选择器。
// 叶子附近的 `:has()`（某一行里有没有某个子元素）不受限。

const ROOT_COMPOUND = /^(?::root|html|body|\.msc-app|\.msc-page)(?![\w-])/;
const BASELINE = 0;

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? cssFiles(path) : name.endsWith(".css") ? [path] : [];
  });
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " "));
}

/** 选择器列表里的每一项，按组合符（空格 > + ~）拆成复合选择器；括号 / 方括号里的不拆。 */
function compounds(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of selector) {
    if (char === "(" || char === "[") depth++;
    if (char === ")" || char === "]") depth--;
    if (depth === 0 && /[\s>+~]/.test(char)) {
      if (current) parts.push(current);
      current = "";
    } else current += char;
  }
  if (current) parts.push(current);
  return parts;
}

function splitList(selector: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of selector) {
    if (char === "(" || char === "[") depth++;
    if (char === ")" || char === "]") depth--;
    if (depth === 0 && char === ",") { items.push(current); current = ""; } else current += char;
  }
  items.push(current);
  return items.map(item => item.trim()).filter(Boolean);
}

/** 找出所有「以根级选择器开头、且自己带 :has( 的复合选择器」。 */
export function rootHasSelectors(css: string): string[] {
  const found: string[] = [];
  const source = stripComments(css);
  // 选择器位于 `{` 之前；@media 等 at-rule 头也会被扫到，但它们不含根级复合选择器 + :has(。
  for (const match of source.matchAll(/([^{}]+)\{/g)) {
    const prelude = match[1].trim();
    if (!prelude || prelude.startsWith("@")) continue;
    for (const item of splitList(prelude)) {
      for (const compound of compounds(item)) {
        if (ROOT_COMPOUND.test(compound) && compound.includes(":has(")) found.push(item);
      }
    }
  }
  return found;
}

test("根级 :has() 选择器为 0（状态写在 <html> 的属性上，见 src/app/rootFlags.ts）", () => {
  const dir = fileURLToPath(new URL("../src", import.meta.url));
  const offenders = cssFiles(dir).flatMap(file => rootHasSelectors(readFileSync(file, "utf8")).map(selector => `${file.replace(dir, "src")}: ${selector}`));
  assert.ok(offenders.length <= BASELINE, `这些选择器把 :has() 挂在大祖先上：\n${offenders.join("\n")}\n改成 rootFlags 写的属性选择器，见 docs/SMOOTHNESS_PLAN.md S1。`);
});

test("扫描器：识别根级 :has()，放过叶子 :has()", () => {
  assert.equal(rootHasSelectors("body:has(.msc-app) #root { color: red }").length, 1);
  assert.equal(rootHasSelectors(":root:has(.x[data-theme=\"night\"]), .a { color: red }").length, 1);
  assert.equal(rootHasSelectors(".a .msc-app:has(.b) > .c { color: red }").length, 1);
  assert.equal(rootHasSelectors(".msc-app[data-x=\"1\"]:not(:has(.b)) { color: red }").length, 1);
  assert.equal(rootHasSelectors(".msc-page:has(> .msc-home-page) { color: red }").length, 1);
  assert.equal(rootHasSelectors(".msc-app .msc-row:has(> .b) { color: red }").length, 0);
  assert.equal(rootHasSelectors(".msc-page-session:has(.b) { color: red }").length, 0);
  assert.equal(rootHasSelectors("/* body:has(.x) {} */ .a { color: red }").length, 0);
});
