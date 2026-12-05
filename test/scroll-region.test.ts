import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "postcss";

const root = fileURLToPath(new URL("../", import.meta.url));
function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? cssFiles(path) : entry.name.endsWith(".css") ? [path] : [];
  });
}
export function overscrollCount(css: string): number {
  let count = 0;
  parse(css).walkDecls(decl => { if (/^overscroll-behavior(?:-[a-z]+)?$/i.test(decl.prop)) count++; });
  return count;
}

// Remaining exceptions are scoped by file: a new file cannot borrow another file's budget.
const baseline: Record<string, number> = {
  "src/account/maxGift.css": 1,
  "src/app/navDrawer.css": 2,
  "src/explain/paperExplain.css": 1,
  "src/help/onboarding.css": 1,
  "src/index.css": 4,
  "src/msc-theme.css": 4,
  "src/multiplayer/multiplayer.css": 1,
  "src/notebookStudy/notebookMaterials.css": 1,
  "src/notebooks/notebooks.css": 1,
  "src/paper-solve.css": 1,
  "src/pwa/pwa.css": 1,
  "src/replyQuote/replyQuote.css": 1,
  "src/review/reviewCardSource.css": 1,
  "src/sideChat/sideChat.css": 2,
  "src/solve/lastStopped.css": 1,
  "src/subscription/subscription.css": 1,
  "src/ui/actionMenu.css": 2
};

test("滚动隔离棘轮扫描属性及轴向变体，忽略注释与相似变量", () => {
  assert.equal(overscrollCount("/* overscroll-behavior:none */ .a { overscroll-behavior:contain; overscroll-behavior-y:none; --overscroll-behavior:contain; }"), 2);
});

test("overscroll-behavior 声明按文件只减不增，总数不超过 26", () => {
  let total = 0;
  for (const file of cssFiles(join(root, "src"))) {
    const count = overscrollCount(readFileSync(file, "utf8"));
    total += count;
    const key = relative(root, file);
    assert.ok(count <= (baseline[key] ?? 0), `${key}: ${count} > ${baseline[key] ?? 0}`);
  }
  assert.ok(total <= 26, `${total} > 26`);
});

test("共用滚动区提供细滚动条和可委托的安全区，回合结束页实际使用", () => {
  const css = readFileSync(join(root, "src/msc-theme.css"), "utf8");
  const ast = parse(css);
  const declarations: Record<string, string> = {};
  ast.walkRules(rule => { if (rule.selector === ".msc-scroll-region") rule.walkDecls(d => { declarations[d.prop] = d.value; }); });
  assert.equal(declarations["scrollbar-width"], "thin");
  assert.equal(declarations["padding-bottom"], "max(var(--msc-safe-scroll-gap, 0px), var(--msc-safe-scroll-inset, env(safe-area-inset-bottom, 0px)))");
  assert.match(css, /\.msc-scroll-region::-webkit-scrollbar\s*\{\s*width: 6px;\s*height: 6px;/);
  assert.match(readFileSync(join(root, "src/main.tsx"), "utf8"), /import "\.\/msc-theme\.css"/);
  assert.match(readFileSync(join(root, "src/solve/SessionEndPanel.tsx"), "utf8"), /className="msc-session-end-scroll msc-scroll-region"/);
  const end = readFileSync(join(root, "src/solve/sessionEnd.css"), "utf8");
  assert.match(end, /--msc-safe-scroll-gap: 24px/);
  assert.match(end, /@media \(max-width: 420px\)[^\n]*--msc-safe-scroll-gap: 16px/);
  parse(end).walkRules(rule => {
    if (rule.selector !== ".msc-session-end-scroll") return;
    rule.walkDecls(decl => { assert.ok(!["padding", "padding-bottom"].includes(decl.prop), "utility owns bottom padding at both widths"); });
  });
});
