import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/app/navDrawer.css", import.meta.url), "utf8");
const tsx = readFileSync(new URL("../src/app/RecentHistory.tsx", import.meta.url), "utf8");

test("最近记录项按下态有纸色反馈", () => {
  assert.match(css, /\.msc-recent-item:active:not\(:disabled\)/);
  assert.match(css, /transition:\s*background-color\s+var\(--dur-fast\)/);
  assert.match(tsx, /data-pressable="shell"/);
});
