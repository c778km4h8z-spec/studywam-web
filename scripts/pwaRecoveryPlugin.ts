import type { Plugin } from "vite";
import { buildPwaRecoveryScript, writePwaRecoveryHash } from "./pwaRecoveryHash.ts";

/** Inline a classic script before Vite's hashed entry and module preloads. */
export function pwaRecoveryPlugin(): Plugin {
  return {
    name: "studywam-pwa-recovery",
    apply: "build",
    async buildStart() {
      await writePwaRecoveryHash();
    },
    transformIndexHtml: {
      order: "post",
      async handler(html) {
        const { script } = await buildPwaRecoveryScript();
        return html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}\n<script data-pwa-recovery>${script}</script>`);
      },
    },
  };
}
