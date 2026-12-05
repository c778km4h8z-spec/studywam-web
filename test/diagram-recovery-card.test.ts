import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { restoreDiagramMarkers } from "../shared/diagramMessage.ts";

const alt = "足球向上运动，重力和空气阻力都竖直向下。";
test("reopening a durable exact ball sentinel renders a completed DiagramText and DiagramCard", async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { default: DiagramText } = await server.ssrLoadModule("/src/ui/DiagramText.tsx");
    const { default: DiagramCard } = await server.ssrLoadModule("/src/ui/DiagramCard.tsx");
    const diagrams = JSON.parse(JSON.stringify([{ at: 6, rejected: true, alt }]));
    const text = "BeforeAfter";
    const restored = restoreDiagramMarkers(text, diagrams);
    assert.ok(restored.includes(alt));
    const fragment = { kind: "diagram", closed: true, json: JSON.stringify({ rejected: true, alt }) };
    const htmls = [renderToStaticMarkup(createElement(DiagramText, { text, diagrams, streaming: false, renderText: (value: string) => value })),
      renderToStaticMarkup(createElement(DiagramCard, { fragment }))];
    for (const html of htmls) {
      assert.match(html, /data-state="done"/);
      assert.match(html, /<svg\b/);
      assert.match(html, /<text[^>]*>重力<\/text>/);
      assert.match(html, /<text[^>]*>空气阻力<\/text>/);
      assert.match(html, /<text[^>]*>向上运动<\/text>/);
      assert.match(html, /不按比例/);
      assert.doesNotMatch(html, /data-state="failed"/);
    }
    assert.match(htmls[0], /Before/);
    assert.match(htmls[0], /After/);
    for (const description of ["足球向上运动", "足球向上运动，重力向下，空气阻力向上。", alt + "另有向上的推力。", "足球并非向上运动，重力和空气阻力都竖直向下。"] ) {
      const html = renderToStaticMarkup(createElement(DiagramText, { text, diagrams: [{ at: 6, rejected: true, alt: description }], streaming: false, renderText: (value: string) => value }));
      assert.match(html, /data-state="failed"/, description);
      assert.doesNotMatch(html, /<svg\b/, description);
    }
  } finally { await server.close(); }
});
