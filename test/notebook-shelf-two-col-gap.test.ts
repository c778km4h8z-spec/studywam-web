import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const polish = readFileSync(new URL("../src/paper-polish.css", import.meta.url), "utf8");

test("书架 761–1099 两列与宽屏三列统一列行距", () => {
  assert.match(
    polish,
    /@media \(min-width: 761px\) and \(max-width: 1099px\)[\s\S]*\.msc-notebook-grid \{ column-gap: 28px; row-gap: 28px; \}/,
  );
});
