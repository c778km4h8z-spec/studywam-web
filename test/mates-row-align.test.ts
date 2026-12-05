import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("会话列表行头像与文案垂直居中对齐", () => {
  const facesRule = css.match(/\.msc-mates-faces\s*\{([^}]+)\}/)?.[1] ?? "";
  const copyRule = css.match(/\.msc-mates-row-copy\s*\{([^}]+)\}/)?.[1] ?? "";
  assert.match(facesRule, /align-items:\s*center/);
  assert.match(facesRule, /height:\s*28px/);
  assert.match(copyRule, /justify-content:\s*center/);
  assert.match(css, /\.msc-mates-row-copy strong[\s\S]*?line-height:\s*1\.35/);
  assert.match(css, /\.msc-mates-row-copy small[\s\S]*?line-height:\s*1\.35/);
});
