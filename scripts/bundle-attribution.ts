/** Measure the static JS closures separately from Workbox's background precache.
 * Run after `vite build --manifest --outDir <dir>`:
 * node --experimental-strip-types scripts/bundle-attribution.ts <dir>
 */
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

type Chunk = { file: string; imports?: string[]; dynamicImports?: string[] };
const directory = resolve(process.argv[2] || 'dist');
const manifest: Record<string, Chunk> = JSON.parse(await readFile(resolve(directory, '.vite/manifest.json'), 'utf8'));
// App is lazy behind authentication but is required to display the signed-in home.
const roots = ['index.html', 'src/App.tsx'];
const seen = new Set<string>();
function visit(key: string): void {
  if (seen.has(key)) return;
  const chunk = manifest[key];
  if (!chunk) throw new Error(`Missing manifest entry: ${key}`);
  seen.add(key);
  for (const imported of chunk.imports || []) visit(imported);
}
roots.forEach(visit);
const files = [...new Set([...seen].map(key => manifest[key].file))].filter(file => file.endsWith('.js'));
const rows = await Promise.all(files.map(async file => {
  const buffer = await readFile(resolve(directory, file));
  return { file, bytes: (await stat(resolve(directory, file))).size, gzip: gzipSync(buffer).length };
}));
console.log(JSON.stringify({ roots, rows, bytes: rows.reduce((n, row) => n + row.bytes, 0), gzip: rows.reduce((n, row) => n + row.gzip, 0), editor: manifest['src/ui/VisualMathEditor.tsx']?.file || 'embedded in original static graph', editorInStaticGraph: seen.has('src/ui/VisualMathEditor.tsx'), dynamicImports: [...new Set([...seen].flatMap(key => manifest[key].dynamicImports || []))] }, null, 2));
