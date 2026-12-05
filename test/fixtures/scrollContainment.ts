import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "postcss";

const shared = parse(readFileSync(new URL("../../src/msc-theme.css", import.meta.url), "utf8"));

/** Follow a legacy selector to its shared containment rule without losing its local layout contract. */
export function assertScrollContained(css: string, selector: string): void {
  let local = false;
  parse(css).walkRules(rule => { if (rule.selectors.includes(selector)) local = true; });
  assert.ok(local, `${selector}: local layout rule remains`);
  let contained = false;
  shared.walkRules(rule => {
    if (!rule.selector.startsWith(":where(.msc-scroll-region,")) return;
    const aliases = rule.selector.slice(7, -1).split(",").map(s => s.trim());
    if (!aliases.includes(selector)) return;
    rule.walkDecls("overscroll-behavior", decl => { if (decl.value === "contain") contained = true; });
  });
  assert.ok(contained, `${selector}: shared scroll chain containment`);
}
