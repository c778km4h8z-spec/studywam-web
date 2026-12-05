import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const desktop = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");
const theme = readFileSync(new URL("../src/theme.css", import.meta.url), "utf8");
const mates = readFileSync(new URL("../src/teammates/teammatesPage.css", import.meta.url), "utf8");

test("侧栏与队友列表分隔线对比度提高", () => {
  // #422 起侧栏右边线走 theme.css 里的 --msc-shell-divider（ink 20%）。
  assert.match(desktop, /\.msc-desktop-sidebar[\s\S]*?border-right:\s*1px solid var\(--msc-shell-divider\)/);
  assert.match(theme, /--msc-shell-divider:\s*color-mix\(in srgb, var\(--ink\) 20%/);
  assert.match(mates, /\.msc-mates-list[\s\S]*?border-right:\s*1px solid color-mix\(in srgb, var\(--ink\) 18%/);
});
