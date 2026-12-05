import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("failed diagram cards omit the text-version prefix for x and keep the redraw button", async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { default: DiagramCard } = await server.ssrLoadModule("/src/ui/DiagramCard.tsx");
    const { diagramCopy: copy } = await server.ssrLoadModule("/src/copy/diagram.ts");
    const render = (alt: string) => renderToStaticMarkup(createElement(DiagramCard, { fragment: { kind: "diagram", closed: true, json: JSON.stringify({ rejected: true, alt }) }, onRedraw: () => {} }));
    for (const alt of ["x", "alt", "图", "----", ""]) {
      const html = render(alt);
      assert.ok(html.includes(copy.failed)); assert.ok(html.includes(copy.redraw));
      assert.equal(html.includes(copy.failedWithAlt), false); assert.equal(html.includes(`<p>${alt}</p>`), false);
    }
    assert.ok(render("A straight line").includes(copy.failedWithAlt));
    assert.ok(render("电子沿着能级依次填入").includes(copy.failedWithAlt));
  } finally { await server.close(); }
});
