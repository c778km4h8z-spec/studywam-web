import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const srcDir = fileURLToPath(new URL("../src", import.meta.url));

function walk(dir: string, out: string[] = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith(".tsx")) out.push(full);
  }
  return out;
}

test("行内 msc-error-msg 不用 assertive alert", () => {
  const bad: string[] = [];
  for (const file of walk(srcDir)) {
    const source = readFileSync(file, "utf8");
    if (!source.includes("msc-error-msg")) continue;
    if (/msc-error-msg[^"'`>\n]{0,120}role="alert"|role="alert"[^"'`>\n]{0,120}msc-error-msg/.test(source)) {
      bad.push(path.relative(srcDir, file));
    }
  }
  assert.deepEqual(bad, []);
});
