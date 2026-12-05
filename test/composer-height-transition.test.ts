import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const msc = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("composer 输入框高度收回使用 --dur-fast 过渡", () => {
  assert.match(
    msc,
    /\.msc-composer-input \{[\s\S]*?transition:\s*height var\(--dur-fast\)/,
  );
  assert.match(
    msc,
    /\.msc-home-composer-input \{[\s\S]*?transition:\s*height var\(--dur-fast\)/,
  );
});
