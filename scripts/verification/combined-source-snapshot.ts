/** Exact acceptance inputs; documentation evidence is excluded to avoid self-hashing. */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const target = process.argv[2];
if (!target) throw new Error("Usage: combined-source-snapshot.ts <receipt.json>");
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const paths = [...new Set([...git("ls-files", "-z").split("\0"),
  ...git("ls-files", "--others", "--exclude-standard", "-z").split("\0")])]
  .filter(path => /^(src\/|shared\/|cloudflare\/|test\/|scripts\/|supabase_.*\.sql$|package(?:-lock)?\.json$|tsconfig.*\.json$|vite\.config\.js$|wrangler\.jsonc$|index\.html$|public\/)/.test(path))
  .sort();
const files: Record<string, string> = {};
for (const path of paths) files[path] = createHash("sha256").update(await readFile(path)).digest("hex");
const inputHash = createHash("sha256").update(JSON.stringify(files)).digest("hex");
await mkdir(dirname(target), { recursive: true });
await writeFile(target, `${JSON.stringify({ capturedAt: new Date().toISOString(), head: git("rev-parse", "HEAD"),
  tree: git("rev-parse", "HEAD^{tree}"), inputHash, count: paths.length, files }, null, 2)}\n`);
console.log(JSON.stringify({ target, head: git("rev-parse", "HEAD"), inputHash, count: paths.length }));
