/** Load the stylesheet once the first formula is rendered in a browser. */
export function createKatexCssLoader(
  importCss: () => Promise<unknown>,
  hasDocument: () => boolean,
): () => void {
  let loading: Promise<unknown> | null = null;
  return () => {
    if (!hasDocument() || loading) return;
    try {
      loading = importCss().catch(() => { loading = null; });
    } catch {
      loading = null;
    }
  };
}

export const ensureKatexCssLoaded = createKatexCssLoader(
  () => import("katex/dist/katex.min.css"),
  () => typeof document !== "undefined",
);
