/** URL metadata is loaded only when a PDF is opened. Bytes stay on this origin. */
const cMaps = import.meta.glob("../../node_modules/pdfjs-dist/cmaps/*.bcmap", { eager: true, query: "?url&no-inline", import: "default" });
const fonts = import.meta.glob("../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}", { eager: true, query: "?url&no-inline", import: "default" });
const wasm = import.meta.glob("../../node_modules/pdfjs-dist/wasm/*.{wasm,js}", { eager: true, query: "?url&no-inline", import: "default" });

export type PdfResourceKind = "cMapUrl" | "standardFontDataUrl" | "wasmUrl";
export type PdfResourceUrls = Record<PdfResourceKind, Record<string, string>>;
const byName = (files: Record<string, unknown>): Record<string, string> => Object.fromEntries(Object.entries(files)
  .filter((row): row is [string, string] => typeof row[1] === "string")
  .map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1), url]));
export const pdfResourceUrls: PdfResourceUrls = { cMapUrl: byName(cMaps), standardFontDataUrl: byName(fonts), wasmUrl: byName(wasm) };
