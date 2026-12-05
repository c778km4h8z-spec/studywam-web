import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mscCss = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");

test("图片灯箱开关用淡入淡出，关闭时不走 paper-out 位移", () => {
  assert.match(mscCss, /\.msc-image-lightbox\[data-presence="exit"\] > \.msc-image-lightbox-dialog[\s\S]*msc-surface-out/);
  assert.doesNotMatch(
    mscCss.slice(mscCss.indexOf(".msc-image-lightbox"), mscCss.indexOf(".msc-entry-image-gallery")),
    /msc-paper-out/,
  );
});

test("图片灯箱在 prefers-reduced-motion 与 data-motion=reduce 下取消动画", () => {
  const block = mscCss.slice(mscCss.indexOf(".msc-image-lightbox"), mscCss.indexOf(".msc-entry-image-gallery"));
  assert.match(block, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.msc-image-lightbox\[data-presence="exit"\][\s\S]*animation:\s*none\s*!important/);
  assert.match(block, /:root\[data-motion="reduce"\] \.msc-image-lightbox\[data-presence="enter"\][\s\S]*animation:\s*none\s*!important/);
});
