import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parse } from "postcss";
import { assertFontFloor, shorthandFontSize } from "./helpers/cssFontSize.ts";

/*
 * V2 Phase 1 视觉基础契约（docs/studywam-v2/DESIGN_SYSTEM.md）
 *
 * 这里只固化"可以被机器判定"的部分：token 单一来源、废弃视觉语言不得回归、
 * 所有 var() 引用都有定义、字号地板、焦点环、交互目标高度。
 * 需要人眼判断的部分（配色观感、200% 字号下的排版）留给人工验收。
 */

const srcDir = fileURLToPath(new URL("../src", import.meta.url));

async function allCssFiles(dir: string = srcDir): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await allCssFiles(full)));
    else if (entry.name.endsWith(".css")) found.push(full);
  }
  return found;
}

const cssFiles = await allCssFiles();
const readAll = async (): Promise<Array<[string, string]>> =>
  Promise.all(cssFiles.map(async (f): Promise<[string, string]> => [f, await readFile(f, "utf8")]));
const stylesheets = await readAll();

function rel(file: string): string {
  return path.relative(fileURLToPath(new URL("..", import.meta.url)), file);
}

/** 去掉注释，避免文档里提到旧 token 就误判。 */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

test("token 只在 theme.css 定义一次：其他样式表不再定义颜色/材质 token", async () => {
  const themeSource = await readFile(new URL("../src/theme.css", import.meta.url), "utf8");
  for (const name of [
    "--paper", "--vellum", "--ink", "--ink-soft", "--ink-faint",
    "--rule", "--edge", "--qing", "--zhu", "--action", "--action-ink", "--focus",
  ]) {
    assert.match(themeSource, new RegExp(`${name}:`), `theme.css 缺少 ${name}`);
  }

  // 允许在 theme.css 之外出现的只有结构性的组件私有变量。
  const allowedLocal = /^--(msc-safe|msc-dock|pwa-|swam-|payment-|subscription-|my-|auth-)/;
  for (const [file, source] of stylesheets) {
    if (file.endsWith("theme.css")) continue;
    for (const match of stripComments(source).matchAll(/^\s*(--[a-z0-9-]+)\s*:/gim)) {
      const name = match[1];
      if (allowedLocal.test(name)) continue;
      // 两个"主题之外"的兜底面允许镜像浅色语义值，理由写在各自文件里：
      //   cover.css           —— 登录封面
      //   auth/auth.css       —— 启动 / 错误恢复页（必须在任何主题下都可读）
      if (file.endsWith("cover.css") || file.endsWith("auth.css")) continue;
      assert.fail(`${rel(file)} 又定义了一套 token ${name}；语义 token 只能来自 theme.css`);
    }
  }
});

test("旧视觉语言不得回归：glass / blur / bloom / 装饰性阴影 / 旧彩色", async () => {
  const banned: Array<[string, RegExp]> = [
    ["backdrop-filter", /backdrop-filter/i],
    ["--glass", /var\(--glass/],
    ["--blur", /var\(--blur\)/],
    ["--bloom-*", /var\(--bloom-/],
    ["--shadow-*", /var\(--shadow-/],
    ["--accent", /var\(--accent\b/],
    ["--green", /var\(--green\b/],
    ["--rust", /var\(--rust\b/],
    ["--blue", /var\(--blue\b/],
    ["--bg", /var\(--bg\)/],
    ["--surface", /var\(--surface\b/],
    ["--border", /var\(--border\b/],
    ["--on-accent", /var\(--on-accent\)/],
    ["--mid", /var\(--mid\)/],
    ["Fraunces", /Fraunces/],
  ];
  for (const [file, source] of stylesheets) {
    const code = stripComments(source);
    for (const [label, pattern] of banned) {
      assert.doesNotMatch(code, pattern, `${rel(file)} 仍在使用已废弃的 ${label}`);
    }
  }
});

test("青/朱不能出现在跟\"学生自己造成的状态\"无关的地方（契约 §A1）", async () => {
  const msc = stylesheets.find(([file]) => rel(file) === "src/msc-theme.css");
  assert.ok(msc, "缺少 msc-theme.css");
  const [, source] = msc!;
  const code = stripComments(source);

  // "跳到最新"是一个导航按钮，hover 状态跟"卡住/未完成"没有任何关系，
  // 不该借朱色表达；真实出现过的缺陷，已修。
  const jumpHoverRule = code.match(/\.msc-jump-to-latest:hover\s*\{[^}]*\}/);
  assert.ok(jumpHoverRule, "缺少「跳到最新」按钮的 hover 样式");
  assert.doesNotMatch(jumpHoverRule![0], /var\(--zhu\)/, "「跳到最新」的 hover 不应该用朱色");

  // 讲题检查的批改结果容器不分青红皂白地固定用青色——批改结果完全可能是
  // 负面的，固定涂青等于替一次可能是差评的反馈冒领了"你做对了"的颜色。
  const feedbackRule = code.match(/\.msc-line-feedback\s*\{[^}]*\}/);
  assert.ok(feedbackRule, "缺少讲题批改结果的样式");
  assert.doesNotMatch(feedbackRule![0], /var\(--qing\)/, "批改结果容器不应该固定涂青色");
  assert.match(feedbackRule![0], /border-left:\s*3px solid var\(--edge\)/, "批改结果容器应该用中性色");
});

test("只允许非装饰性阴影：任何 box-shadow 都必须是 none", async () => {
  for (const [file, source] of stylesheets) {
    for (const match of stripComments(source).matchAll(/box-shadow:\s*([^;]+);/g)) {
      assert.equal(
        match[1].trim(),
        "none",
        `${rel(file)} 出现装饰性阴影 ${match[1].trim()}；V2 层次只能由 tier 与 rule 表达`,
      );
    }
  }
});

test("每个 var(--…) 引用都在某处有定义", async () => {
  const defined = new Set();
  for (const [, source] of stylesheets) {
    for (const match of stripComments(source).matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) {
      defined.add(match[1]);
    }
  }
  const missing = new Map();
  for (const [file, source] of stylesheets) {
    for (const match of stripComments(source).matchAll(/var\((--[a-zA-Z0-9-]+)/g)) {
      if (!defined.has(match[1])) {
        if (!missing.has(match[1])) missing.set(match[1], new Set());
        missing.get(match[1]).add(rel(file));
      }
    }
  }
  assert.equal(
    missing.size,
    0,
    `存在未定义的变量引用：${[...missing].map(([k, v]) => `${k} (${[...v].join(", ")})`).join("; ")}`,
  );
});

test("metadata 字号地板 12px：11px 只留给大写字距 kicker", async () => {
  for (const [file, source] of stylesheets) {
    const lines = stripComments(source).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!/font-size:\s*11(\.5)?px/.test(lines[i])) continue;
      // 找到所在规则块，只有 uppercase + letter-spacing 的 kicker 才允许留在 11px
      let start = i;
      while (start >= 0 && !lines[start].includes("{")) start -= 1;
      let end = i;
      while (end < lines.length && !lines[end].includes("}")) end += 1;
      const block = lines.slice(start, end + 1).join(" ");
      if (/msc-badge|msc-sidebar-badge/.test(block)) continue; // 纸感规范明确允许角标 11px 加粗。
      const isKicker = /text-transform:\s*uppercase/.test(block) && /letter-spacing/.test(block);
      assert.ok(
        isKicker,
        `${rel(file)}:${i + 1} 的 ${lines[i].trim()} 低于 12px 且不是 uppercase kicker`,
      );
    }
  }
});

test("scaled font-size and font shorthand keep the 12px floor at the smallest text scale", () => {
  for (const [file, source] of stylesheets) {
    parse(source).walkDecls(declaration => {
      // Retain the historical metadata/kicker policy above. New calc values must
      // not evade it; shorthand sizes need the same check as font-size.
      const value = declaration.prop === "font"
        ? shorthandFontSize(declaration.value)
        : declaration.prop === "font-size" && declaration.value.includes("calc(")
          ? declaration.value
          : null;
      if (value) assertFontFloor(value, 0.92, `${rel(file)}:${declaration.source?.start?.line}`);
    });
  }
});

test("font floor rejects undersized calc values, including sizes hidden in font shorthand", () => {
  assert.throws(() => assertFontFloor("calc(12px * var(--text-scale))", 0.92, "font-size"), /below 12px/);
  const size = shorthandFontSize("700 calc(12px * var(--text-scale))/calc(28px * var(--text-scale)) var(--ui)");
  assert.equal(size, "calc(12px * var(--text-scale))");
  assert.throws(() => assertFontFloor(size!, 0.92, "font"), /below 12px/);
  assert.throws(() => assertFontFloor(shorthandFontSize("700 11px/28px var(--ui)")!, 1, "font"), /below 12px/);
  assert.doesNotThrow(() => assertFontFloor("calc(14.5px * var(--text-scale))", 0.92, "font-size"));
});

test("键盘焦点：focus-visible 块不得取消 outline", async () => {
  for (const [file, source] of stylesheets) {
    const lines = stripComments(source).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!/outline:\s*(none|0)\s*;/.test(lines[i])) continue;
      let start = i;
      while (start >= 0 && !lines[start].includes("{")) start -= 1;
      let end = i;
      while (end < lines.length && !lines[end].includes("}")) end += 1;
      // `:focus:not(:focus-visible)`（没有键盘焦点时去掉环）不是 focus-visible 块，先剔掉再判断。
      const block = lines.slice(start, end + 1).join(" ").replace(/:not\(:focus-visible\)/g, "");
      assert.doesNotMatch(
        block,
        /:focus-visible/,
        `${rel(file)}:${i + 1} 在 :focus-visible 里移除了 outline`,
      );
    }
  }
  const focusSource = await readFile(new URL("../src/focus.css", import.meta.url), "utf8");
  assert.match(focusSource, /outline:\s*var\(--focus\)/);
  assert.match(focusSource, /outline-offset:\s*var\(--focus-offset\)/);
});

test("移动端主要交互目标不小于 46px", async () => {
  const minimum = new Set([
    "msc-tab", "msc-sidebar-item", "msc-btn", "msc-question-choice-item",
    "msc-history-view-tab", "msc-action-menu-cancel", "msc-jump-to-latest",
    "auth-input-wrap", "auth-mode-switch",
  ]);
  for (const [file, source] of stylesheets) {
    const lines = stripComments(source).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const match = lines[i].match(/min-height:\s*(\d+)px/);
      if (!match) continue;
      const value = Number(match[1]);
      if (value >= 46) continue;
      let start = i;
      while (start >= 0 && !lines[start].includes("{")) start -= 1;
      const selector = lines[start];
      if (![...minimum].some((cls) => selector.includes(cls))) continue;
      assert.fail(`${rel(file)}:${i + 1} ${selector.trim()} 只有 ${value}px，低于 46px`);
    }
  }
});

test("按钮高度、水平留白与间距令牌只有主题源定义", async () => {
  const themeSource = await readFile(new URL("../src/theme.css", import.meta.url), "utf8");
  for (const [name, value] of [["btn-h", "44px"], ["btn-h-touch", "46px"], ["btn-pad-x", "16px"], ["btn-gap", "8px"]]) {
    assert.match(themeSource, new RegExp(`--${name}:\\s*${value}`));
    for (const [file, source] of stylesheets) {
      if (rel(file) === "src/theme.css") continue;
      assert.doesNotMatch(source, new RegExp(`--${name}\\s*:`), `${rel(file)} 不应重复定义 --${name}`);
    }
  }
});

test("radius：纸面直角、控件手绘圆角，999px 留给拥有的东西", async () => {
  const themeSource = await readFile(new URL("../src/theme.css", import.meta.url), "utf8");
  assert.match(themeSource, /--radius:\s*0px/);
  assert.match(themeSource, /--radius-own:\s*999px/);

  for (const [file, source] of stylesheets) {
    for (const match of stripComments(source).matchAll(/border(?:-[a-z]+)?-radius:\s*([^;]+);/g)) {
      const value = match[1].trim();
      assert.ok(
        value === "var(--radius)" || value === "var(--radius-own)" || value === "var(--radius-hand)" || value === "var(--radius-pencil)",
        `${rel(file)} 出现字面量圆角 ${value}；必须使用 --radius / --radius-own`,
      );
    }
  }
});

test("字体角色：手写体用于正文与界面，mono 用于数字", async () => {
  const themeSource = await readFile(new URL("../src/theme.css", import.meta.url), "utf8");
  assert.match(themeSource, /--voice:\s*var\(--ui\)/);
  assert.match(themeSource, /--ui:\s*Kalam,\s*"Kalam Fallback",\s*"ZCOOL KuaiLe",\s*"ZCOOL KuaiLe Fallback"/);
  assert.match(themeSource, /--meas:\s*var\(--ui\)/);

  // 组件只允许通过 token 指定字体族（fonts.css 里的 @font-face 另管）
  for (const [file, source] of stylesheets) {
    if (file.endsWith("fonts.css")) continue;
    for (const match of stripComments(source).matchAll(/font-family:\s*([^;]+);/g)) {
      const value = match[1].trim();
      assert.ok(
        /^var\(--(voice|ui|meas)\)/.test(value) || value === "inherit",
        `${rel(file)} 直接写死了字体族 ${value}；请使用 --voice / --ui / --meas`,
      );
    }
  }
});
