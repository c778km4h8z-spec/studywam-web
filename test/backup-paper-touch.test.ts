import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/backup/backup.css", import.meta.url), "utf8");

test("备份提示间距与按下态", () => {
  assert.match(css, /备份提示：间距、按下态、空态/);
  assert.match(css, /\.msc-backup-page[\s\S]*?gap:\s*24px/);
  assert.match(css, /\.msc-backup-page \.msc-btn:not\(:disabled\):active[\s\S]*?scale\(var\(--press-scale\)\)/);
});
