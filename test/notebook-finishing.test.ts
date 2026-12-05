import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { readFileSync } from "node:fs";

test("书本卡点使用卡过节点及单行摘要，待整理不继承 plain 纹理", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { default: StuckPoint } = await vite.ssrLoadModule("/src/wrongBook/WrongBookStuckPoint.tsx");
    const { default: Cover } = await vite.ssrLoadModule("/src/notebooks/NotebookCover.tsx");
    const html = renderToStaticMarkup(React.createElement(StuckPoint, { entry: { id: "one", stuckPoint: { text: "受力方向", source: "student", confirmed: true } }, mode: "display", onSave() {} }));
    assert.match(html, /msc-notebook-stuck-node/);
    assert.match(html, /上次没想通：/);
    assert.match(html, /受力方向/);
    const pending = renderToStaticMarkup(React.createElement(Cover, { pending: true, wrongCount: 1, cardCount: 0, onOpen() {} }));
    assert.match(pending, /is-pending/);
    assert.doesNotMatch(pending, /cover-plain|msc-notebook-spine/);
  } finally { await vite.close(); }
});

test("书本多选固定在内容底部，跨学科说明为灰色并给列表预留空间", () => {
  const css = readFileSync(new URL("../src/notebooks/notebooks.css", import.meta.url), "utf8");
  assert.match(css, /\.msc-notebook-selection-bar\s*\{\s*position: fixed;/);
  assert.match(css, /\.msc-notebook-selection-note\s*\{[^}]*color: var\(--ink-faint\)/);
  assert.match(css, /\.has-notebook-selection\s*\{ padding-bottom: 150px;/);
  assert.match(css, /\.msc-notebook-selection-bar \{ left: 264px;/);
  assert.match(css, /\.msc-notebook-page \.msc-entry-stuck-point\s*\{[^}]*background: var\(--vellum\)/);
});
