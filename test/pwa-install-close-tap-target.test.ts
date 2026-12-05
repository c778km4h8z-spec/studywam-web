import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/pwa/pwa.css", import.meta.url), "utf8");

test("PWA 安装关闭按钮热区达到 tap 尺寸", () => {
  const rules = [...css.matchAll(/\.pwa-install-banner__close,\s*\n\.pwa-install-guide__close \{[\s\S]*?\n\}/g)];
  const rule = rules.find(block => block[0].includes("place-items: center"))![0];
  assert.match(rule, /min-width: var\(--tap\)/);
  assert.match(rule, /min-height: var\(--tap\)/);
  assert.match(rule, /width: 27px/);
  assert.match(rule, /height: 27px/);
  assert.doesNotMatch(rule, /(?:^|\n)\s*width:\s*var\(--tap\)/);
  const updateClose = css.match(/\.pwa-update-banner__close \{[^}]+\}/)![0];
  assert.doesNotMatch(updateClose, /min-width: var\(--tap\)/);
});
