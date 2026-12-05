import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const paperSolveCss = readFileSync(new URL("../src/paper-solve.css", import.meta.url), "utf8");
const mscThemeCss = readFileSync(new URL("../src/msc-theme.css", import.meta.url), "utf8");
const parts = readFileSync(new URL("../src/solve/conversationParts.tsx", import.meta.url), "utf8");

test("发送按钮在 composer 里固定为正方形 tap 区域，禁用态只调透明度", () => {
  assert.match(
    paperSolveCss,
    /\.msc-app \.msc-composer \.msc-chat-send[\s\S]*?width:\s*var\(--tap\)/,
  );
  assert.match(
    paperSolveCss,
    /\.msc-app \.msc-composer \.msc-chat-send[\s\S]*?height:\s*var\(--tap\)/,
  );
  assert.match(
    mscThemeCss,
    /\.msc-chat-send \{[\s\S]*?min-height:\s*var\(--tap\)/,
  );
  assert.match(
    mscThemeCss,
    /@media \(max-width: 560px\)[\s\S]*?\.msc-composer \.msc-chat-send[\s\S]*?height:\s*var\(--tap\)/,
  );
  assert.match(
    paperSolveCss,
    /\.msc-app \.msc-composer \.msc-chat-send:disabled[\s\S]*?opacity:\s*0\.45/,
  );
  assert.match(paperSolveCss, /\.msc-chat-send-glyph[\s\S]*?width:\s*22px/);
});

test("发送/停止图标共用固定 glyph 槽，停止图标与 HandIcon 同尺寸", () => {
  assert.match(parts, /className="msc-chat-send-glyph"/);
  assert.match(parts, /<Square size=\{22\} \/>/);
});
