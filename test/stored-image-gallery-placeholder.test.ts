import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/ui/StoredImageGallery.tsx", import.meta.url), "utf8");

test("缩略图解码前渲染固定高度占位", () => {
  assert.match(source, /loaded\.status === "loading"/);
  assert.match(source, /msc-image-add-placeholder/);
  assert.match(source, /aria-busy="true"/);
});
