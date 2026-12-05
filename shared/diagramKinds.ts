import type { DiagramBase, DiagramRole, DiagramSpec, SketchShape, TreeNode } from "./diagramSpec.ts";

/** Diagram kinds beyond plot / number line / force / flow, validated with the same helpers as the rest of
 * validateSpec (diagramSpec.ts), so every error reads `field:reason` and answer labels are scrubbed alike. */
export const DIAGRAM_KINDS = ["graph", "tree", "timeline", "venn", "table", "sketch"] as const;
export type SpecHelpers = {
  str(v: unknown, max: number, name: string, required?: boolean, exact?: boolean): string;
  num(v: unknown, name: string): number;
  role(v: unknown, name: string): DiagramRole;
  list(v: unknown, name: string, min: number, max: number): Record<string, unknown>[];
  bool(v: unknown, name: string, fallback?: boolean): boolean;
  scrub(label: string, name: string): string;
  fail(name: string, reason: string): void;
  record(v: unknown): Record<string, unknown>;
};
export const SKETCH_MAX_HEIGHT = 150;
const TREE_MAX_NODES = 16, TREE_MAX_DEPTH = 4;

export function validateKind(s: Record<string, unknown>, base: DiagramBase, h: SpecHelpers): DiagramSpec {
  const { str, num, list, bool, scrub, fail, record } = h;
  const role = (v: unknown, name: string) => h.role(v ?? "given", name);
  const note = (v: unknown, max: number, name: string) => scrub(str(v, max, name, false), name);
  const items = (v: unknown, name: string, max: number) => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) { fail(name, "invalid_array"); return []; }
    if (v.length > max) fail(name, "count");
    return v.slice(0, max).map((item, i) => scrub(str(item, 12, `${name}[${i}]`), `${name}[${i}]`)).filter(Boolean);
  };
  switch (s.type) {
    case "graph": {
      const nodes = list(s.nodes, "nodes", 2, 10).map((n, i) => ({ id: str(n.id, 32, `nodes[${i}].id`, true, true), label: str(n.label, 16, `nodes[${i}].label`),
        note: note(n.note, 30, `nodes[${i}].note`), role: role(n.role, `nodes[${i}]`) }));
      const ids = new Set(nodes.map(n => n.id));
      if (ids.size !== nodes.length) fail("nodes", "duplicate_id");
      const edges = list(s.edges, "edges", 1, 16).map((e, i) => {
        const from = str(e.from, 32, `edges[${i}].from`, true, true), to = str(e.to, 32, `edges[${i}].to`, true, true);
        if (!ids.has(from) || !ids.has(to)) fail(`edges[${i}]`, "unknown_node");
        if (from === to) fail(`edges[${i}]`, "self_loop");
        return { from, to, label: note(e.label, 10, `edges[${i}].label`), dashed: bool(e.dashed, `edges[${i}].dashed`) };
      });
      return { ...base, type: "graph", directed: bool(s.directed, "directed", true), nodes, edges };
    }
    case "tree": {
      let count = 0;
      const node = (v: unknown, name: string, depth: number): TreeNode => {
        const n = record(v); count++;
        if (!v || typeof v !== "object" || Array.isArray(v)) fail(name, "invalid_object");
        if (depth > TREE_MAX_DEPTH) fail(name, "depth");
        const children = n.children === undefined ? [] : list(n.children, `${name}.children`, 0, 6).map((child, i) => node(child, `${name}.children[${i}]`, depth + 1));
        return { label: str(n.label, 16, `${name}.label`), note: note(n.note, 30, `${name}.note`), role: role(n.role, name), ...(children.length ? { children } : {}) };
      };
      const root = node(s.root, "root", 1);
      if (count < 2 || count > TREE_MAX_NODES) fail("root", "count");
      return { ...base, type: "tree", root };
    }
    case "timeline": {
      const events = list(s.events, "events", 2, 10).map((e, i) => ({ when: str(e.when, 12, `events[${i}].when`), label: str(e.label, 20, `events[${i}].label`),
        note: note(e.note, 40, `events[${i}].note`), role: role(e.role, `events[${i}]`) }));
      return { ...base, type: "timeline", events };
    }
    case "venn": {
      const sets = list(s.sets, "sets", 2, 3).map((set, i) => ({ label: str(set.label, 12, `sets[${i}].label`), items: items(set.items, `sets[${i}].items`, 4), role: role(set.role, `sets[${i}]`) }));
      const seen = new Set<string>();
      const overlaps = list(s.overlaps, "overlaps", 0, 4).map((o, i) => {
        const name = `overlaps[${i}]`, members = Array.isArray(o.sets) ? [...new Set(o.sets)] : [];
        if (members.length < 2 || members.some(m => typeof m !== "number" || !Number.isInteger(m) || m < 0 || m >= sets.length)) fail(`${name}.sets`, "invalid_sets");
        const key = [...members].sort().join(",");
        if (seen.has(key)) fail(`${name}.sets`, "duplicate"); seen.add(key);
        return { sets: (members as number[]).sort((a, b) => a - b), items: items(o.items, `${name}.items`, 4) };
      });
      return { ...base, type: "venn", sets, overlaps };
    }
    case "table": {
      const columns = Array.isArray(s.columns) ? s.columns.map((c, i) => str(c, 16, `columns[${i}]`, false)) : (fail("columns", "invalid_array"), []);
      if (columns.length < 2 || columns.length > 4) fail("columns", "count");
      const rows = list(s.rows, "rows", 1, 8).map((r, i) => {
        const cells = Array.isArray(r.cells) ? r.cells.map((c, j) => note(c, 30, `rows[${i}].cells[${j}]`)) : (fail(`rows[${i}].cells`, "invalid_array"), []);
        if (cells.length !== columns.length) fail(`rows[${i}].cells`, "count");
        return { cells, role: role(r.role, `rows[${i}]`) };
      });
      return { ...base, type: "table", columns, rows };
    }
    default: {
      const height = num(s.height, "height");
      if (height < 20 || height > SKETCH_MAX_HEIGHT) fail("height", "range");
      const x = (v: unknown, name: string) => { const n = num(v, name); if (n < 0 || n > 100) fail(name, "outside_canvas"); return n; };
      const y = (v: unknown, name: string) => { const n = num(v, name); if (n < 0 || n > height) fail(name, "outside_canvas"); return n; };
      const size = (v: unknown, name: string) => { const n = num(v, name); if (n <= 0 || n > 100) fail(name, "range"); return n; };
      const point = (v: unknown, name: string): [number, number] => Array.isArray(v) && v.length === 2 ? [x(v[0], `${name}.x`), y(v[1], `${name}.y`)] : (fail(name, "invalid_point"), [0, 0]);
      const shapes = list(s.shapes, "shapes", 1, 40).map((sh, i): SketchShape => {
        const name = `shapes[${i}]`;
        if (sh.fill !== undefined && !["none", "soft", "solid"].includes(String(sh.fill))) fail(`${name}.fill`, "invalid_fill");
        const common = { role: role(sh.role, name), dashed: bool(sh.dashed, `${name}.dashed`), fill: (sh.fill ?? "none") as "none" | "soft" | "solid", label: note(sh.label, 16, `${name}.label`) };
        switch (sh.kind) {
          case "rect": return { ...common, kind: "rect", x: x(sh.x, `${name}.x`), y: y(sh.y, `${name}.y`), w: size(sh.w, `${name}.w`), h: size(sh.h, `${name}.h`) };
          case "circle": return { ...common, kind: "circle", cx: x(sh.cx, `${name}.cx`), cy: y(sh.cy, `${name}.cy`), r: size(sh.r, `${name}.r`) };
          case "ellipse": return { ...common, kind: "ellipse", cx: x(sh.cx, `${name}.cx`), cy: y(sh.cy, `${name}.cy`), rx: size(sh.rx, `${name}.rx`), ry: size(sh.ry, `${name}.ry`) };
          case "arc": return { ...common, kind: "arc", cx: x(sh.cx, `${name}.cx`), cy: y(sh.cy, `${name}.cy`), r: size(sh.r, `${name}.r`), start: num(sh.start, `${name}.start`), end: num(sh.end, `${name}.end`) };
          case "line": case "arrow": return { ...common, kind: sh.kind, from: point(sh.from, `${name}.from`), to: point(sh.to, `${name}.to`) };
          case "polyline": case "polygon": {
            const points = Array.isArray(sh.points) ? sh.points.slice(0, 24).map((p, j) => point(p, `${name}.points[${j}]`)) : [];
            if (points.length < 2 || (Array.isArray(sh.points) && sh.points.length > 24)) fail(`${name}.points`, "count");
            return { ...common, kind: sh.kind, points };
          }
          case "path": {
            const d = str(sh.d, 600, `${name}.d`, true, true);
            // Absolute and relative move / line / curve commands with plain numbers only (no exponents, which the scaler would
            // read as commands): no arcs (use "arc"), nothing else.
            if (!/^[MLHVCSQTZmlhvcsqtz0-9.,\s-]+$/.test(d)) fail(`${name}.d`, "invalid_path");
            return { ...common, kind: "path", d };
          }
          case "text": {
            if (sh.size !== undefined && !["small", "medium", "large"].includes(String(sh.size))) fail(`${name}.size`, "invalid_size");
            if (sh.anchor !== undefined && !["start", "middle", "end"].includes(String(sh.anchor))) fail(`${name}.anchor`, "invalid_anchor");
            return { ...common, kind: "text", x: x(sh.x, `${name}.x`), y: y(sh.y, `${name}.y`), text: note(sh.text, 24, `${name}.text`),
              size: (sh.size ?? "medium") as "small" | "medium" | "large", anchor: (sh.anchor ?? "middle") as "start" | "middle" | "end" };
          }
          default: fail(`${name}.kind`, "unsupported"); return { ...common, kind: "text", x: 0, y: 0, text: "" };
        }
      });
      return { ...base, type: "sketch", height, shapes };
    }
  }
}
