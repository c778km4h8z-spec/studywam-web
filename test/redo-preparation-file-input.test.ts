import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/solve/RedoPreparation.tsx", import.meta.url), "utf8");

test("重做错题两个加图文件框不用 hidden", () => {
  assert.match(source, /activateHiddenFileInput/);
  const inputs = [...source.matchAll(/<input[\s\S]*?type="file"[\s\S]*?(?:\/>|>[\s\S]*?<\/input>)/g)];
  assert.equal(inputs.length, 2);
  for (const match of inputs) {
    assert.match(match[0], /msc-visually-hidden/);
    assert.match(match[0], /tabIndex=\{-1\}/);
    assert.doesNotMatch(match[0], /\shidden\b/);
  }
});
