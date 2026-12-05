import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// T2: when the question sidebar is folded away on wide screens, the first line (the question) must show again; paper-solve.css keeps hiding
// it only while the sidebar is visible. Source-level checks in the style of test/teacher-chat-space-layout.test.ts.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const homeCss = read("src/home/home.css");
const desktopShell = read("src/desktop-shell.css");
const paperSolve = read("src/paper-solve.css");

// The body of the @media block that starts with `header` (these blocks hold flat rules only, so the first "\n}" closes it).
const mediaBlock = (css: string, header: string) => {
  const start = css.indexOf(header);
  assert.notEqual(start, -1, `missing ${header}`);
  const end = css.indexOf("\n}", start);
  return css.slice(start, end);
};

test("T2：主页老师宽屏收起侧栏的块里，第一条题目重新显示", () => {
  const block = mediaBlock(homeCss, "@media (min-width: 1024px) and (max-width: 1599px) {");
  assert.match(block, /\.msc-home-page \.msc-home-teacher \.paper-solve-sidebar \{ display: none; \}/);
  assert.match(block, /\.msc-home-page \.msc-home-teacher \.paper-solve-page \.msc-line-item\.is-opener \{ display: grid; \}/);
});

test("T2：普通做题页辅助栏收起时，第一条题目重新显示", () => {
  const hide = '.msc-app[data-workspace-auxiliary="false"] .paper-solve-sidebar { display: none; }';
  const start = desktopShell.indexOf(hide);
  assert.notEqual(start, -1);
  // The rule must sit in the same ≥1024px block as the hide rule.
  const blockStart = desktopShell.lastIndexOf("@media (min-width: 1024px) {", start);
  const blockEnd = desktopShell.indexOf("\n}", start);
  assert.ok(blockStart !== -1 && blockStart < start && start < blockEnd);
  const block = desktopShell.slice(blockStart, blockEnd);
  assert.match(block, /\.msc-app\[data-workspace-auxiliary="false"\] \.paper-solve-page \.msc-line-item\.is-opener \{ display: grid; \}/);
});

test("T2：侧栏显示时 paper-solve.css 仍在 ≥1024px 隐藏第一条题目，不重复", () => {
  const block = mediaBlock(paperSolve, "@media (min-width: 1024px) {\n  .paper-solve-page:not(.is-active)");
  assert.match(block, /\.paper-solve-sidebar \{ display: block;/);
  assert.match(block, /\.paper-solve-page \.msc-line-item\.is-opener \{ display: none; \}/);
});
