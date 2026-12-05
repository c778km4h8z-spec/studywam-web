import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/wrongBook/WrongBookNewImagePicker.tsx", import.meta.url), "utf8");

test("错题本新建上传文件框不用 hidden", () => {
  assert.match(source, /activateHiddenFileInput/);
  const fileInput = source.match(/<input[\s\S]*?type="file"[\s\S]*?\/>/)?.[0] ?? "";
  assert.match(fileInput, /msc-visually-hidden/);
  assert.match(fileInput, /tabIndex=\{-1\}/);
  assert.doesNotMatch(fileInput, /\shidden\b/);
});
