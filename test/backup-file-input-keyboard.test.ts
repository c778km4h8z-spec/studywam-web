import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/backup/BackupPage.tsx", import.meta.url), "utf8");

test("备份页选文件不滚页", () => {
  assert.match(source, /activateHiddenFileInput/);
  assert.doesNotMatch(source, /fileInputRef/);
  assert.doesNotMatch(source, /chooseBackup/);
  const fileInput = source.match(/<input[\s\S]*?type="file"[\s\S]*?\/>/)?.[0] ?? "";
  assert.match(fileInput, /msc-visually-hidden/);
  assert.doesNotMatch(fileInput, /\shidden\b/);
});
