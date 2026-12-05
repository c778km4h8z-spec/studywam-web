import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const theme = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");
const app = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const desktop = readFileSync(new URL("../src/desktop-shell.css", import.meta.url), "utf8");

test("主页与队友页主列不叠滚动", () => {
  assert.match(theme, /\.msc-page\.msc-page-mates\s*\{[\s\S]*?overflow:\s*hidden/);
  assert.match(desktop, /\.msc-page\.msc-page-mates\s*\{[\s\S]*?overflow:\s*hidden/);
  // 类由 App 按页签写上（取代 .msc-page:has(> .msc-home-page)）：主页在 solve 页签，队友页在 teammates 页签。
  assert.match(app, /tab === "solve" \|\| tab === "teammates" \? " msc-page-mates"/);
});
