import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// 触屏基线（docs/SMOOTHNESS_PLAN.md S4）：
// 1. `:hover` 样式只给有鼠标的设备，必须在 `@media (hover: hover)` 里，否则触屏点完按钮 hover 样式会粘住不退；
// 2. 全局关掉系统的点按高亮，按压反馈由各控件自己的按下缩小承担。
// `src/mcp-widgets/` 的 CSS 会被打进 ChatGPT 小组件产物，目前没有 `:hover`，不在豁免之列（有了再说）。

const BASELINE = 0;
const root = fileURLToPath(new URL("../", import.meta.url));

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? cssFiles(path) : name.endsWith(".css") ? [path] : [];
  });
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, match => match.replace(/[^\n]/g, " "));
}

const HOVER_MEDIA = /\(\s*(?:any-)?hover\s*:\s*hover\s*\)/;

/** 返回「不在 hover 媒体查询里、带 :hover 的规则」的行号（每条规则一项）。 */
export function bareHoverRules(css: string): number[] {
  const text = stripComments(css);
  const found: number[] = [];
  const stack: Array<{ guarded: boolean }> = [];
  let start = 0;
  let line = 1;
  let startLine = 1;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\n") line++;
    if (char === "{") {
      const prelude = text.slice(start, i).trim();
      const parentGuarded = stack.some(entry => entry.guarded);
      if (prelude.startsWith("@")) {
        stack.push({ guarded: /^@media\b/.test(prelude) && HOVER_MEDIA.test(prelude) });
      } else {
        if (prelude.includes(":hover") && !parentGuarded) found.push(startLine + (text.slice(start, i).match(/^\s*/)?.[0].split("\n").length ?? 1) - 1);
        stack.push({ guarded: false });
      }
      start = i + 1;
      startLine = line;
    } else if (char === "}" || char === ";") {
      if (char === "}") stack.pop();
      start = i + 1;
      startLine = line;
    }
  }
  return found;
}

test("扫描器自测：认得裸 :hover，也认得被 hover 媒体查询包住的", () => {
  const sample = [
    ".a:hover { color: red; }",
    "/* .c:hover { color: red; } */",
    "@media (hover: hover) { .b:hover { color: red; } }",
    "@media (max-width: 600px) {",
    "  .d:hover, .d:focus-visible { color: red; }",
    "  @media (hover: hover) { .e:hover { color: red; } }",
    "}",
    "@media (any-hover: hover) {",
    "  .f:hover {",
    "    color: red;",
    "  }",
    "}",
    ".g:active { color: red; }",
  ].join("\n");
  assert.deepEqual(bareHoverRules(sample), [1, 5]);
  assert.deepEqual(bareHoverRules("@media (hover: hover) {\n  .x:hover,\n  .y:hover { color: red; }\n}"), []);
});

test("src 下的 :hover 规则都包在 @media (hover: hover) 里", () => {
  const offenders = cssFiles(join(root, "src")).flatMap(file =>
    bareHoverRules(readFileSync(file, "utf8")).map(line => `${relative(root, file)}:${line}`));
  assert.ok(offenders.length <= BASELINE, `这些 :hover 规则要包进 @media (hover: hover)：\n${offenders.join("\n")}`);
});

test("全局样式关掉系统点按高亮", () => {
  const css = stripComments(readFileSync(join(root, "src/index.css"), "utf8"));
  assert.match(css, /html\s*\{[^}]*-webkit-tap-highlight-color:\s*transparent/);
});
