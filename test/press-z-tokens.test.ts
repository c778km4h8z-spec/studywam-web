import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "postcss";

const root = fileURLToPath(new URL("../", import.meta.url));
function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? cssFiles(full) : entry.name.endsWith(".css") ? [full] : [];
  });
}
const sheets = cssFiles(join(root, "src")).map(file => ({ file: relative(root, file), ast: parse(readFileSync(file, "utf8")) }));
// Exact file + selector + value + occurrence budgets: deleting one cannot fund another selector.
// -1: decorative paint behind content; 1/2: existing local sibling ordering, not global surface tiers.
const localZBaseline = {
  "src/app/phoneSlim.css | .msc-app .paper-solve-page .paper-home-sheet > .msc-home-composer | 2": 1,
  "src/auth/cover.css | .swam-cover__inner | 1": 1,
  "src/desktop-shell.css | .msc-desktop-sidebar | 2": 1,
  "src/memory/memory.css | .msc-memory-switch input | 1": 1,
  "src/msc-theme.css | .msc-header | 1": 1,
  "src/msc-theme.css | .msc-page | 1": 1,
  "src/msc-theme.css | .msc-image-viewer-trigger:focus-visible | 1": 1,
  "src/msc-theme.css | .msc-image-lightbox-dialog | 1": 1,
  "src/msc-theme.css | .msc-confirm-dialog | 1": 1,
  "src/msc-theme.css | .msc-bounce[data-motion=\"open\"] .msc-bounce-ball:nth-child(2) | 1": 1,
  "src/msc-theme.css | .msc-bounce-trace | -1": 1,
  "src/msc-theme.css | .msc-bounce[data-motion=\"swap\"] .msc-bounce-ball:nth-child(1) | 1": 1,
  "src/multiplayer/multiplayer.css | .msc-room-panel-head | 1": 1,
  "src/notebookStudy/notebookMaterials.css | .msc-material-remove | 1": 1,
  "src/notebooks/notebooks.css | .msc-notebook-spine | 2": 1,
  "src/pwa/pwa.css | .pwa-install-guide | 1": 1,
  "src/reviewChat/reviewChat.css | .msc-review-chat-rate > .msc-review-chat-buttons ~ .msc-review-chat-hint,\n.msc-review-chat-rate > .msc-review-chat-buttons ~ .msc-review-chat-error | 2": 1,
  "src/teacherThread/teacherBubbles.css | .msc-conversation-column.is-teacher-bubbles > .msc-chat-composer.msc-composer::before | -1": 1,
  "src/teacherThread/teacherThread.css | .teacher-thread > .teacher-thread-status | 2": 1,
  "src/teammates/teammatesPage.css | .msc-mates-limit | 1": 1,
  "src/ui/actionMenu.css | .msc-action-menu | 1": 1
} as const;

const zSteps = {
  "--z-raised": 3,
  "--z-sticky": 5,
  "--z-sticky-front": 6,
  "--z-floating": 30,
  "--z-panel": 40,
  "--z-room-drawer": 55,
  "--z-drawer": 60,
  "--z-overlay": 70,
  "--z-selection": 79,
  "--z-dialog": 80,
  "--z-dialog-front": 81,
  "--z-image-viewer": 90,
  "--z-onboarding-notice": 219,
  "--z-onboarding": 220,
  "--z-modal": 1000,
  "--z-toast": 1100,
  "--z-priority": 1200
} as const;
const pressSteps = { "--press-scale": "0.97", "--press-scale-strong": "0.96", "--press-scale-soft": "0.98", "--press-scale-gentle": "0.99" } as const;

test("层级和按压令牌只在 theme.css :root 定义，保留全部历史值与顺序", () => {
  for (const [token, value] of Object.entries({ ...zSteps, ...pressSteps })) {
    const definitions: string[] = [];
    for (const { file, ast } of sheets) ast.walkDecls(token, decl => {
      assert.equal(file, "src/theme.css");
      assert.equal(decl.parent?.type === "rule" && decl.parent.selector, ":root");
      definitions.push(decl.value);
    });
    assert.deepEqual(definitions, [String(value)], token);
  }
});

test("裸数字 z-index 只减不增：仅保留登记的局部叠放", () => {
  const counts: Record<string, number> = {};
  for (const { file, ast } of sheets) ast.walkDecls("z-index", decl => {
    if (!/^-?\d+$/.test(decl.value)) return;
    assert.equal(decl.parent?.type, "rule");
    const selector = decl.parent?.type === "rule" ? decl.parent.selector : "";
    const key = `${file} | ${selector} | ${decl.value}`;
    counts[key] = (counts[key] ?? 0) + 1;
  });
  for (const [key, count] of Object.entries(counts)) {
    assert.ok(count <= (localZBaseline[key as keyof typeof localZBaseline] ?? 0), `新增裸层级：${key}`);
  }
});

// No active-press exceptions. Entry/exit/selection keyframes are independent animations,
// not pointer feedback: keep their .94/.99/etc. geometry unchanged.
function barePressScales(css: string): string[] {
  const found: string[] = [];
  parse(css).walkRules(rule => {
    if (!rule.selector.includes(":active")) return;
    rule.walkDecls(decl => {
      const token = /^var\(--press-scale(?:-strong|-soft|-gentle)?\)$/;
      if (decl.prop === "scale" && !token.test(decl.value)) found.push(rule.selector);
      if (decl.prop !== "transform") return;
      // Remove only approved complete calls; any remaining scale function needs review.
      const remaining = decl.value.replace(/scale(?:X|Y|3d)?\(\s*var\(--press-scale(?:-strong|-soft|-gentle)?\)\s*\)/g, "");
      if (/scale(?:X|Y|3d)?\(/.test(remaining)) found.push(rule.selector);
    });
  });
  return found;
}

test("按压缩放只能引用令牌，没有裸数字豁免", () => {
  for (const { file, ast } of sheets) assert.deepEqual(barePressScales(ast.toString()), [], file);
});

test("按压扫描覆盖组合选择器、媒体查询、轴向缩放和 scale 简写，不误伤动画", () => {
  assert.equal(barePressScales(`
    @media (pointer: fine) { .a:active, .b { transform: translateY(1px) scale(.97); } }
    .c:active { transform: scaleX(0.99); }
    .d:active { scale: .98; }
    .zero:active { transform: scale(0); }
    .calc:active { transform: scale(calc(.9 + .07)); }
    .other:active { transform: scale(var(--unknown)); }
    .e:active { transform: scale(var(--press-scale)); }
    @keyframes enter { from { transform: scale(.94); } }
    /* .f:active { transform: scale(.97); } */
  `).length, 6);
});
