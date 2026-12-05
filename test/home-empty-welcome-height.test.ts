import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const home = readFileSync(new URL("../src/home/home.css", import.meta.url), "utf8");

test("空会话欢迎区预留高度，减少与有内容切换时的跳动", () => {
  assert.match(home, /\.msc-welcome-scroll\.is-empty \.msc-welcome-copy[\s\S]*?min-height:\s*min\(400px,\s*50vh\)/);
  assert.match(home, /\.msc-welcome-scroll\.is-empty \.paper-home-sheet[\s\S]*?min-height:\s*min\(320px,\s*42vh\)/);
});
