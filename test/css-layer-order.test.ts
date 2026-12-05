import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

const LAYER_FILES = ["src/index.css", "src/app-base.css", "src/theme.css"];
const LAYER_NAMES = /@layer\s+(reset|app-base|theme)\b/;

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? cssFiles(path) : entry.name.endsWith(".css") ? [path] : [];
  });
}

test("index.css 声明固定层序 reset < app-base < theme", () => {
  assert.match(read("src/index.css"), /@layer reset, app-base, theme;/);
});

test("app-base.css 与 theme.css 整份包在各自的层里", () => {
  const appBase = read("src/app-base.css").replace(/^\s*(\/\*[\s\S]*?\*\/\s*)*/, "");
  assert.ok(appBase.startsWith("@layer app-base {"), "app-base.css 应以 @layer app-base { 开头");

  const theme = read("src/theme.css");
  assert.ok(theme.trimStart().startsWith("@layer theme {"), "theme.css 应以 @layer theme { 开头");
  assert.ok(theme.trimEnd().endsWith("}"), "theme.css 应以 } 结尾");

  const opens = theme.split("{").length - 1;
  const closes = theme.split("}").length - 1;
  assert.equal(opens, closes, "theme.css 的花括号应成对");
});

test("除三份固定文件外，没有其他 CSS 声明这三层", () => {
  const offenders: string[] = [];
  for (const file of cssFiles(join(root, "src"))) {
    const rel = relative(root, file).split("\\").join("/");
    if (LAYER_FILES.includes(rel)) continue;
    if (LAYER_NAMES.test(readFileSync(file, "utf8"))) offenders.push(rel);
  }
  assert.deepEqual(offenders, []);
});
