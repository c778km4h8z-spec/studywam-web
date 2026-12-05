import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const homeCss = readFileSync(new URL("../src/home/home.css", import.meta.url), "utf8");

test("HomeComposer 工具条折行时预留双行高度，避免欢迎区被顶走", () => {
  assert.match(
    homeCss,
    /\.msc-app \.paper-solve-page \.msc-home-composer-toolbar[\s\S]*?flex-wrap:\s*wrap/,
  );
  assert.match(
    homeCss,
    /@media \(max-width: 640px\)[\s\S]*?\.msc-home-composer-toolbar[\s\S]*?min-height:\s*calc\(var\(--tap\) \* 2/,
  );
});
