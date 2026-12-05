import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createAskClaudeRequestHandler } from "../cloudflare/api/handlers/ask-claude.ts";
import type { CloudflareEnv } from "../cloudflare/api/types.ts";
import { extractDiagram, validateSpec, type DiagramSpec } from "../shared/diagramSpec.ts";
import { projectDiagramMessage, restoreDiagramMarkers, validStoredDiagrams } from "../shared/diagramMessage.ts";
import { SseParser } from "../shared/sse.ts";
import { buildScene } from "../src/ui/diagramScene.ts";

const base = (title: string, alt: string) => ({ schemaVersion: 1 as const, title, alt });
// Independent examples exercise each kind's actual data, rather than replacing every repair with a flow.
const fixtures: DiagramSpec[] = [
  { ...base("Parabola", "The parabola has a minimum below the x axis"), type: "plot", x: [-2, 2], y: [-2, 4],
    fns: [{ expr: "x^2-1", label: "Quadratic", role: "given" }], points: [{ x: 0, y: -1, role: "given", label: "Minimum" }] },
  { ...base("Two regions", "Numbers below one and the separate point three"), type: "number_line", range: [-4, 4],
    intervals: [{ from: "-inf", to: 1, fromOpen: true, toOpen: true, role: "given" }], points: [{ at: 3, open: false, role: "given" }] },
  { ...base("Moving cart", "A cart moves right with a rightward push and balanced vertical forces"), type: "force", body: { shape: "block", label: "Cart" }, surface: { kind: "floor" },
    forces: [{ name: "G", angleDeg: -90, size: "medium", at: "center", role: "given" }, { name: "N", angleDeg: 90, size: "medium", at: "contact", role: "given" },
      { name: "F", angleDeg: 0, size: "small", at: "center", role: "given" }], motion: { angleDeg: 0, label: "v" } },
  { ...base("Water cycle", "Evaporation leads to condensation and rain returns the water"), type: "flow",
    steps: [{ label: "Evaporation", role: "given" }, { label: "Condensation", role: "given" }, { label: "Rain", role: "given" }], loop: { label: "Returns" } },
  { ...base("Food relations", "Grass feeds rabbits and rabbits feed foxes"), type: "graph", directed: true,
    nodes: [{ id: "grass", label: "Grass", role: "given" }, { id: "rabbit", label: "Rabbit", role: "given" }, { id: "fox", label: "Fox", role: "given" }],
    edges: [{ from: "grass", to: "rabbit", label: "feeds" }, { from: "rabbit", to: "fox", label: "feeds" }] },
  { ...base("Classification", "Animals include birds and fish"), type: "tree", root: { label: "Animals", role: "given",
    children: [{ label: "Birds", role: "given" }, { label: "Fish", role: "given" }] } },
  { ...base("Plant growth", "A seed sprouts before its first leaves appear"), type: "timeline",
    events: [{ when: "Day 1", label: "Seed", role: "given" }, { when: "Day 3", label: "Sprout", role: "given" }, { when: "Day 7", label: "Leaves", role: "given" }] },
  { ...base("Sets of numbers", "Two and three are prime while two and four are even"), type: "venn",
    sets: [{ label: "Prime", items: ["3"], role: "given" }, { label: "Even", items: ["4"], role: "given" }], overlaps: [{ sets: [0, 1], items: ["2"] }] },
  { ...base("Material properties", "Copper conducts electricity while rubber insulates"), type: "table", columns: ["Material", "Property"],
    rows: [{ cells: ["Copper", "Conductor"], role: "given" }, { cells: ["Rubber", "Insulator"], role: "given" }] },
  { ...base("Container", "A rectangular container holds a circular object"), type: "sketch", height: 70,
    shapes: [{ kind: "rect", x: 10, y: 10, w: 80, h: 50, role: "given", fill: "none" },
      { kind: "circle", cx: 50, cy: 35, r: 12, role: "given", fill: "soft", label: "42" }] },
];
const user = { id: "22222222-2222-4222-8222-222222222222", user_metadata: {}, app_metadata: {}, aud: "authenticated", created_at: "2026-10-30" } as User;
const before = "Before the diagram.\n", after = "\nAfter the diagram.";
const usage = { prompt_tokens: 10, completion_tokens: 5 };
function canonical(spec: DiagramSpec): DiagramSpec {
  const result = validateSpec(JSON.stringify(spec));
  assert.ok(result.ok && result.spec, `${spec.type}: ${result.errors.join(",")}`);
  assert.deepEqual(result.fixes, [], `${spec.type} fixture fits its schema without corrections`);
  return result.spec;
}

function assertMeaning(spec: DiagramSpec) {
  switch (spec.type) {
    case "plot": assert.equal(spec.fns?.[0].expr, "x^2-1"); assert.deepEqual(spec.points?.map(p => [p.x, p.y]), [[0, -1]]); break;
    case "number_line": assert.deepEqual(spec.intervals?.map(i => [i.from, i.to, i.toOpen]), [["-inf", 1, true]]); assert.equal(spec.points?.[0].at, 3); break;
    case "force": assert.equal(spec.body.shape, "block"); assert.deepEqual(spec.forces.map(f => [f.name, f.angleDeg, f.at]), [["G", -90, "center"], ["N", 90, "contact"], ["F", 0, "center"]]); assert.equal(spec.motion?.angleDeg, 0); break;
    case "flow": assert.deepEqual(spec.steps.map(s => s.label), ["Evaporation", "Condensation", "Rain"]); assert.equal(spec.loop?.label, "Returns"); break;
    case "graph": assert.deepEqual(spec.edges.map(e => [e.from, e.to]), [["grass", "rabbit"], ["rabbit", "fox"]]); assert.equal(spec.directed, true); break;
    case "tree": assert.equal(spec.root.label, "Animals"); assert.deepEqual(spec.root.children?.map(n => n.label), ["Birds", "Fish"]); break;
    case "timeline": assert.deepEqual(spec.events.map(e => [e.when, e.label]), [["Day 1", "Seed"], ["Day 3", "Sprout"], ["Day 7", "Leaves"]]); break;
    case "venn": assert.deepEqual(spec.sets.map(s => s.items), [["3"], ["4"]]); assert.deepEqual(spec.overlaps, [{ sets: [0, 1], items: ["2"] }]); break;
    case "table": assert.deepEqual(spec.columns, ["Material", "Property"]); assert.deepEqual(spec.rows.map(r => r.cells), [["Copper", "Conductor"], ["Rubber", "Insulator"]]); break;
    case "sketch": assert.equal(spec.height, 70); assert.equal(spec.shapes[0].kind, "rect"); assert.ok(spec.shapes[1].kind === "circle"); assert.deepEqual([spec.shapes[1].cx, spec.shapes[1].cy, spec.shapes[1].r, spec.shapes[1].label], [50, 35, 12, "42"]); break;
  }
}

function assertRoundtrip(text: string, expected: DiagramSpec) {
  const projected = projectDiagramMessage(text);
  assert.equal(projected.displayText, before + after);
  assert.equal(projected.diagrams?.length, 1);
  const diagram = projected.diagrams![0];
  assert.equal(diagram.at, before.length);
  assert.equal(diagram.rejected, undefined);
  assert.equal(diagram.pending, undefined);
  assert.deepEqual(diagram.spec, canonical(expected));
  assert.ok(diagram.spec);
  assertMeaning(diagram.spec);
  const stored = JSON.parse(JSON.stringify(projected.diagrams));
  assert.equal(validStoredDiagrams(stored, projected.displayText), true);
  const reopened = projectDiagramMessage(restoreDiagramMarkers(projected.displayText, stored));
  assert.deepEqual(reopened, projected);
  return projected;
}

async function runHandler(spec: DiagramSpec, initial: string, stream: boolean, repair?: string) {
  const requests: Record<string, any>[] = [];
  const handler = createAskClaudeRequestHandler({ getClient: () => ({} as SupabaseClient), requireUser: async () => user,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body)); requests.push(body);
      assert.ok(requests.length <= (repair ? 2 : 1), "no additional repair or provider retry");
      if (requests.length > 1) {
        assert.ok(repair, "format compatibility must not call repair");
        assert.equal(body.stream, undefined);
        assert.deepEqual(body.response_format, { type: "json_object" });
        const context = JSON.parse(body.messages[1].content);
        assert.equal(context.json, initial);
        assert.ok(context.errors.includes("title:invalid_text"));
      }
      const reply = requests.length === 1 ? `${before}<diagram>${initial}</diagram>${after}` : repair!;
      if (body.stream) {
        const frames = Array.from({ length: Math.ceil(reply.length / 11) }, (_, i) => `data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(i * 11, (i + 1) * 11) } }] })}\n\n`).join("");
        return new Response(frames + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage })}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      }
      return Response.json({ choices: [{ message: { content: reply }, finish_reason: "stop" }], usage });
    },
  });
  const response = await handler(new Request("https://offline.invalid/api/ask-claude", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subject: "physics", mode: "solve", modelKey: "default", memoryTools: false, stream, thinking: false,
      messages: [{ role: "user", content: `Explain this supplied diagram: ${spec.alt}` }] }) }),
  { DEEPSEEK_API_KEY: "offline", DIAGRAM_ENABLED: "true", UNLIMITED_MODE: "true", CONTEXT: "dev" } as CloudflareEnv);
  assert.equal(response.status, 200, await response.clone().text());
  const wire = await response.text(), events = stream ? new SseParser().push(wire) : [];
  const chunks: string[] = stream ? events.filter(event => event.event === "delta").map(event => JSON.parse(event.data).text || "") : [JSON.parse(wire).content[0].text];
  if (stream) assert.equal(events.at(-1)?.event, "done");
  return { requests, wire, chunks, text: chunks.join("") };
}

for (const fixture of fixtures) for (const stream of [false, true]) {
  test(`${fixture.type}: real ${stream ? "SSE" : "JSON"} handler repairs once and preserves canonical persistence`, async () => {
    const leak = `INVALID_RAW_${fixture.type}`;
    const invalid = JSON.stringify({ ...fixture, title: null, invalidOnly: leak });
    assert.equal(validateSpec(invalid).ok, false, "compatibility must not mask a structural error");
    const result = await runHandler(fixture, invalid, stream, JSON.stringify(fixture));
    assert.equal(result.requests.length, 2, "one answer plus exactly one repair");
    assertRoundtrip(result.text, fixture);
    assert.equal(result.wire.includes(leak), false, "no event or response field leaks the invalid descriptor");
    assert.equal(result.text.includes(leak), false, "invalid fragments cannot leak across multiple deltas");
    for (const chunk of result.chunks) assert.equal(chunk.includes(leak), false);
    assert.equal(result.text.includes('"title":null'), false);
  });
}

// Every number in these fixtures belongs to an explicitly numeric schema field; string labels stay strings.
function formatOnly(value: unknown): unknown {
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(formatOnly);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "schemaVersion" && key !== "role").map(([key, item]) => [key, formatOnly(item)]));
  return value;
}
test("all ten kinds normalize omitted version/roles, numeric strings and one JSON fence without repair", async () => {
  assert.equal(fixtures.length, 10);
  for (const fixture of fixtures) {
    const raw = `\`\`\`json\n${JSON.stringify(formatOnly(fixture))}\n\`\`\``;
    const result = await runHandler(fixture, raw, false);
    assert.equal(result.requests.length, 1, fixture.type);
    assertRoundtrip(result.text, fixture);
    assert.equal(result.text.includes("```"), false);
  }
});

test("all ten canonical kinds reopen as real completed SVG cards with finite scenes at three widths", async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { default: DiagramText } = await server.ssrLoadModule("/src/ui/DiagramText.tsx");
    const { default: DiagramCard } = await server.ssrLoadModule("/src/ui/DiagramCard.tsx");
    for (const fixture of fixtures) {
      const stored = assertRoundtrip(`${before}<diagram>${JSON.stringify(canonical(fixture))}</diagram>${after}`, fixture);
      const diagrams = JSON.parse(JSON.stringify(stored.diagrams));
      const restored = restoreDiagramMarkers(stored.displayText, diagrams);
      const fragment = extractDiagram(restored).find(f => f.kind === "diagram");
      assert.ok(fragment?.kind === "diagram" && fragment.closed);
      const htmls = [renderToStaticMarkup(createElement(DiagramText, { text: stored.displayText, diagrams, streaming: false, renderText: (value: string) => value })),
        renderToStaticMarkup(createElement(DiagramCard, { fragment }))];
      for (const html of htmls) {
        assert.match(html, /data-state="done"/, fixture.type);
        assert.match(html, /<svg\b/, fixture.type);
        assert.doesNotMatch(html, /data-state="(?:failed|drawing|pending)"|msc-diagram-(?:failed|pending)/, fixture.type);
      }
      assert.match(htmls[0], /Before the diagram/);
      assert.match(htmls[0], /After the diagram/);
      for (const width of [220, 390, 460]) {
        const scene = buildScene(canonical(fixture), { width });
        assert.doesNotMatch(JSON.stringify(scene), /NaN|Infinity|undefined/, `${fixture.type} at ${width}`);
        assert.ok([...scene.strokes, ...scene.plain, ...scene.curves, ...scene.dots, ...scene.texts].length > 0);
        const coordinates = scene.viewBox.split(" ").map(Number);
        assert.equal(coordinates.length, 4);
        assert.ok(coordinates.every(Number.isFinite));
        assert.ok(coordinates[2] > 0 && coordinates[3] > 0);
        const finiteNumbers = (value: unknown): void => {
          if (typeof value === "number") assert.ok(Number.isFinite(value));
          else if (Array.isArray(value)) value.forEach(finiteNumbers);
          else if (value && typeof value === "object") Object.values(value).forEach(finiteNumbers);
        };
        finiteNumbers(scene);
      }
    }
  } finally { await server.close(); }
});
