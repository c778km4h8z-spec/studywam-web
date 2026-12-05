import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createKatexCssLoader } from "../src/ui/katexCss.ts";

test("KaTeX CSS waits for a document and loads once", async () => {
  let browser = false;
  let calls = 0;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const load = createKatexCssLoader(() => { calls += 1; return pending; }, () => browser);

  load();
  assert.equal(calls, 0);
  browser = true;
  load();
  load();
  assert.equal(calls, 1);
  finish();
  await pending;
  load();
  assert.equal(calls, 1);
});

test("a failed CSS import is handled and can be retried", async () => {
  let calls = 0;
  const load = createKatexCssLoader(() => {
    calls += 1;
    return calls === 1 ? Promise.reject(new Error("offline")) : Promise.resolve();
  }, () => true);

  load();
  await Promise.resolve();
  load();
  assert.equal(calls, 2);
  load();
  assert.equal(calls, 2);
});

test("a synchronous CSS import failure is handled and can be retried", () => {
  let calls = 0;
  const load = createKatexCssLoader(() => {
    calls += 1;
    if (calls === 1) throw new Error("offline");
    return Promise.resolve();
  }, () => true);

  assert.doesNotThrow(load);
  load();
  assert.equal(calls, 2);
  load();
  assert.equal(calls, 2);
});

test("the shared renderer and its widget dependency stay free of the CSS loader", () => {
  const sharedMathText = readFileSync(new URL("../src/ui/mathText.ts", import.meta.url), "utf8");
  const widgetMathText = readFileSync(new URL("../src/mcp-widgets/MathText.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(sharedMathText, /katexCss|ensureKatexCssLoaded/);
  assert.doesNotMatch(widgetMathText, /katexCss|ensureKatexCssLoaded|katex\/dist/);
});

test("both main-site formula entry points trigger the CSS loader", () => {
  const mathText = readFileSync(new URL("../src/ui/MathText.tsx", import.meta.url), "utf8");
  const visualMathEditor = readFileSync(new URL("../src/ui/VisualMathEditor.tsx", import.meta.url), "utf8");
  assert.match(mathText, /import\s*\{\s*ensureKatexCssLoaded\s*\}\s*from\s*["']\.\/katexCss\.ts["']/);
  assert.match(mathText, /const hasMath = containsMathSyntax\(source\)/);
  assert.match(mathText, /if \(hasMath\) ensureKatexCssLoaded\(\)/);
  assert.match(visualMathEditor, /import\s*\{\s*ensureKatexCssLoaded\s*\}\s*from\s*["']\.\/katexCss\.ts["']/);
  assert.match(visualMathEditor, /if \(html\.includes\('class="katex'\)\) ensureKatexCssLoaded\(\)/);
  assert.match(visualMathEditor, /renderEditorHtml\(source\)/);
  assert.match(visualMathEditor, /renderEditorHtml\(nextSource\)/);
});
