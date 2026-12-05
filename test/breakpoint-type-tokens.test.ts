import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "postcss";
import { WORKSPACE_WIDE } from "../src/app/workspaceLayout.ts";
import { HOME_SINGLE_COLUMN_QUERY } from "../src/teammates/paneHistory.ts";
import { breakpointBaseline, fontPxBaseline } from "./fixtures/breakpointTypeBaseline.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = join(dir, entry.name);
    return entry.isDirectory() ? cssFiles(full) : entry.name.endsWith(".css") ? [full] : [];
  });
}
const sheets = cssFiles(join(root, "src")).map(file => ({ file: relative(root, file), ast: parse(readFileSync(file, "utf8")) }));
const breakpoints = [480, 720, 1024, 1440];
const fontSteps = { "--fs-xs": 12, "--fs-sm": 13, "--fs-md": 14, "--fs-body": 15, "--fs-lg": 16, "--fs-xl": 18, "--fs-2xl": 24, "--fs-3xl": 32 };

function unlistedWidths(params: string): string[] {
  const widths: string[] = [];
  for (const match of params.matchAll(/\(([^()]*\bwidth\b[^()]*)\)/gi)) {
    const condition = match[1].trim().replace(/\s+/g, " ");
    const legacy = condition.match(/^(min|max)-width:\s*(\d+)px$/i);
    const range = condition.match(/^width\s*(>=|<)\s*(\d+)px$/i);
    const canonical = legacy
      ? breakpoints.includes(Number(legacy[2]) + (legacy[1].toLowerCase() === "max" ? 1 : 0))
      : range && breakpoints.includes(Number(range[2]));
    if (!canonical) widths.push(condition);
  }
  // Nested or variable width expressions must be reviewed, never silently skipped.
  if (/\bwidth\b/i.test(params) && !/\([^()]*\bwidth\b[^()]*\)/i.test(params)) widths.push(params);
  return widths;
}

// Keep function arguments together and stop at the top-level line-height slash.
function fontSizePart(value: string): string {
  let depth = 0;
  let token = "";
  for (const char of `${value} `) {
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (depth === 0 && /[\s/]/.test(char)) {
      if (/^(?:\d*\.?\d+(?:px|rem|em|%)|(?:calc|clamp|min|max)\()/i.test(token)) return token;
      if (char === "/") return "";
      token = "";
    } else token += char;
  }
  return "";
}
function bareFontPixels(prop: string, value: string): string[] {
  const size = prop === "font-size" ? value : prop === "font" ? fontSizePart(value) : "";
  return [...size.matchAll(/(?<![\w.-])(\d*\.?\d+)px\b/gi)].map(match => String(Number(match[1])));
}
function counts(kind: "width" | "font"): Record<string, number> {
  const found: Record<string, number> = {};
  const add = (file: string, value: string) => { const key = `${file} | ${value}`; found[key] = (found[key] ?? 0) + 1; };
  for (const { file, ast } of sheets) {
    if (kind === "width") ast.walkAtRules("media", rule => { for (const width of unlistedWidths(rule.params)) add(file, width); });
    else ast.walkDecls(decl => { for (const px of bareFontPixels(decl.prop, decl.value)) add(file, px); });
  }
  return found;
}
function assertBudget(actual: Record<string, number>, baseline: Record<string, number>): void {
  for (const [key, count] of Object.entries(actual)) assert.ok(count <= (baseline[key] ?? 0), `新增存量：${key} (${count} > ${baseline[key] ?? 0})`);
}

test("名单外宽度断点只减不增，不能跨文件或条件挪用基线", () => {
  assertBudget(counts("width"), breakpointBaseline);
});
test("裸 px 字号种类与每文件用量只减不增，包括 calc、clamp 与 font 简写", () => {
  assertBudget(counts("font"), fontPxBaseline);
  const allowed = new Set(Object.keys(fontPxBaseline).map(key => key.split(" | ")[1]));
  for (const key of Object.keys(counts("font"))) assert.ok(allowed.has(key.split(" | ")[1]), key);
});
test("八级字号只在 theme.css :root 定义，令牌具体值固定", () => {
  for (const { ast } of sheets) ast.walkDecls(/^--fs-/, decl => {
    assert.ok(Object.hasOwn(fontSteps, decl.prop), `未登记字号令牌：${decl.prop}`);
  });
  for (const [token, value] of Object.entries(fontSteps)) {
    const definitions: string[] = [];
    for (const { file, ast } of sheets) ast.walkDecls(token, decl => {
      assert.equal(file, "src/theme.css");
      assert.equal(decl.parent?.type === "rule" && decl.parent.selector, ":root");
      definitions.push(decl.value);
    });
    assert.deepEqual(definitions, [`${value}px`], token);
  }
});
test("1024 断点与双栏和主页单栏协议相接", () => {
  assert.equal(WORKSPACE_WIDE, 1024);
  assert.equal(HOME_SINGLE_COLUMN_QUERY, `(max-width: ${WORKSPACE_WIDE - 1}px)`);
  const design = readFileSync(join(root, "docs/studywam-v2/DESIGN_SYSTEM.md"), "utf8");
  assert.ok(design.includes("480 / 720 / 1024 / 1440"));
});
test("扫描器识别范围、组合条件、非 px 断点和字号简写，不把行高或注释算成字号", () => {
  assert.deepEqual(unlistedWidths("(min-width: 720px) and (max-width: 1023px)"), []);
  assert.deepEqual(unlistedWidths("(width >= 720px) and (width < 1024px)"), []);
  assert.deepEqual(unlistedWidths("(min-width: 721px), (max-width: 760px), (width >= 48rem)"), ["min-width: 721px", "max-width: 760px", "width >= 48rem"]);
  assert.deepEqual(unlistedWidths("(max-height: 900px) and (pointer: coarse)"), []);
  assert.deepEqual(bareFontPixels("font-size", "clamp(12px, 2vw, 13.5px)"), ["12", "13.5"]);
  assert.deepEqual(bareFontPixels("font", "600 calc(14.5px * var(--text-scale))/24px var(--ui)"), ["14.5"]);
  assert.deepEqual(bareFontPixels("font", "italic 14px/22px sans-serif"), ["14"]);
  assert.deepEqual(bareFontPixels("font-size", "var(--fs-sm)"), []);
  assert.deepEqual(bareFontPixels("padding", "13px"), []);
  const ast = parse("/* .a { font-size: 999px } */ .b { font: 14px/22px sans-serif }");
  const px: string[] = [];
  ast.walkDecls(decl => { px.push(...bareFontPixels(decl.prop, decl.value)); });
  assert.deepEqual(px, ["14"]);
  assert.throws(() => assertBudget({ "new.css | 14": 1 }, { "old.css | 14": 1 }));
  assert.throws(() => assertBudget({ "old.css | 14": 2 }, { "old.css | 14": 1 }));
});
test("报告辅助文字并到相邻阶梯，记忆页仅合并两个局部折行断点", () => {
  const report = sheets.find(sheet => sheet.file === "src/report/report.css")!.ast;
  const values: Record<string, string> = {};
  report.walkDecls("font-size", decl => { if (decl.parent?.type === "rule") values[decl.parent.selector] = decl.value; });
  assert.equal(values[".max-insights-result h3"], "var(--fs-xl)");
  assert.equal(values[".msc-report-entry-problem"], "var(--fs-sm)");
  assert.equal(values[".msc-report-letter-evidence-button em"], "var(--fs-xs)");
  assert.equal(values[".msc-report-letter-list span,\n.msc-report-letter-action span,\n.msc-report-letter-change p"], "var(--fs-sm)");
  const memory = sheets.find(sheet => sheet.file === "src/memory/memory.css")!.ast;
  const queries: string[] = [];
  memory.walkAtRules("media", rule => { queries.push(rule.params); });
  assert.equal(queries.filter(query => query === "(max-width: 719px)").length, 2);
  assert.ok(queries.includes("(min-width: 1024px)"));
});
