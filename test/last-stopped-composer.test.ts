import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/solve/lastStopped.css", import.meta.url), "utf8");

test("上次停在这里卡片在 slim 屏限高，避免挡住吸底输入", () => {
  const block = css.match(/@media \(max-width: 560px\)\s*\{[\s\S]*?\.msc-last-stopped-card[\s\S]*?\}/)?.[0];
  assert.ok(block, "缺少 slim 限高块");
  assert.match(block!, /max-height:\s*min\(220px,\s*36dvh\)/);
  assert.match(block!, /overflow-y:\s*auto/);
});
