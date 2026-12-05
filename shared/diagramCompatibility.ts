import { diagramRecoveryCopy, diagramCardinalAngles, upwardBallDescriptionLocale } from "./copy/diagramRecovery.ts";
import { copyFor } from "./i18n.ts";

type Data = Record<string, unknown>;
const object = (v: unknown): v is Data => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const own = (v: Data, key: string) => Object.hasOwn(v, key);
const numeric = (v: unknown): unknown => typeof v === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim()) && Number.isFinite(Number(v)) ? Number(v) : v;
/** One complete JSON fence only: no prose, nested fences or executable parsing. */
export function unwrapDiagramJson(raw: string): string {
  const match = raw.trim().match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i);
  return match && !match[1].includes("```") ? match[1] : raw;
}
/** Format changes only. The caller must still run the original complete validator. */
export function compatibleDiagramData(input: Data): { data: Data; errors: string[]; fixes: string[] } {
  const errors: string[] = [], fixes: string[] = [];
  let data = input;
  // An explicit version is authoritative, including null and the string "1".
  if (own(data, "schemaVersion") && data.schemaVersion !== 1) return { data, errors, fixes };
  if (data.rejected === true && Object.keys(data).every(k => k === "rejected" || k === "alt") && typeof data.alt === "string") {
    const locale = upwardBallDescriptionLocale(data.alt);
    if (locale) {
      const copy = copyFor(diagramRecoveryCopy, locale);
      data = { schemaVersion: 1, type: "force", title: copy.title, alt: data.alt,
        body: { shape: "ball", label: copy.ball }, surface: { kind: "none" },
        forces: [{ name: copy.gravity, angleDeg: -90, size: "medium", role: "given", note: copy.qualitative },
          { name: copy.drag, angleDeg: -90, size: "medium", role: "given", note: copy.qualitative }],
        motion: { angleDeg: 90, label: copy.upward } };
      fixes.push("force:explicit_description_recovered");
    }
  }
  if (!own(data, "schemaVersion")) { data.schemaVersion = 1; fixes.push("schemaVersion:defaulted"); }
  const numbers = (v: Data, keys: string[]) => { for (const key of keys) if (own(v, key)) { const n = numeric(v[key]); if (n !== v[key]) { v[key] = n; fixes.push(`${key}:numeric_string`); } } };
  const pair = (v: unknown) => { if (Array.isArray(v)) for (let i = 0; i < v.length; i++) v[i] = numeric(v[i]); };
  const rows = (v: unknown, fn: (item: Data) => void) => { if (Array.isArray(v)) for (const item of v) if (object(item)) fn(item); };
  const role = (v: Data, reportDefault = true) => {
    if (!own(v, "role")) { v.role = "given"; if (reportDefault) fixes.push("role:defaulted"); }
    else if (!["given", "student", "highlight"].includes(String(v.role)) || typeof v.role !== "string") errors.push("role:invalid_role");
  };
  const alias = (v: Data, target: string, aliases: string[], convert: (x: unknown) => unknown = x => x) => {
    for (const key of aliases) if (own(v, key)) {
      const value = convert(v[key]);
      if (own(v, target) && convert(v[target]) !== value) errors.push(`${target}:conflicting_alias`);
      else if (!own(v, target)) { v[target] = value; fixes.push(`${target}:alias`); }
      delete v[key];
    }
  };
  const direction = (v: unknown): unknown => {
    const n = numeric(v); if (typeof n === "number") return n;
    return typeof v === "string" && own(diagramCardinalAngles, v.toLowerCase()) ? diagramCardinalAngles[v.toLowerCase()] : v;
  };
  const angle = (v: Data) => {
    numbers(v, ["angleDeg"]);
    // Only the new angle alias needs unit disambiguation. Canonical angleDeg
    // and cardinal directions keep their established, explicit semantics.
    if (own(v, "angle")) {
      const units = ["angleUnit", "unit"].filter(key => own(v, key));
      const degrees = (unit: unknown) => typeof unit === "string" && ["deg", "degrees", "°"].includes(unit.trim().toLowerCase());
      if (units.some(key => !degrees(v[key]))) errors.push("angleDeg:unsupported_unit");
      if (units.length > 1 && degrees(v.angleUnit) !== degrees(v.unit)) errors.push("angleDeg:conflicting_unit");
      const suffixed = typeof v.angle === "string" ? v.angle.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(?:°|deg)$/i) : null;
      if (!suffixed && !units.length) errors.push("angleDeg:missing_unit");
      if (suffixed) v.angle = numeric(suffixed[1]);
      alias(v, "angleDeg", ["angle"], numeric);
    }
    if (own(v, "direction") && (typeof v.direction !== "string" || !own(diagramCardinalAngles, v.direction.toLowerCase()))) errors.push("angleDeg:invalid_direction");
    alias(v, "angleDeg", ["direction"], direction);
  };
  switch (data.type) {
    case "plot":
      pair(data.x); pair(data.y);
      rows(data.fns, v => { role(v); pair(v.domain); });
      rows(data.series, v => { role(v); if (Array.isArray(v.points)) v.points.forEach(pair); });
      rows(data.points, v => { role(v); numbers(v, ["x", "y"]); });
      rows(data.vlines, v => numbers(v, ["x"]));
      if (object(data.gap)) numbers(data.gap, ["x", "from", "to"]);
      break;
    case "number_line":
      pair(data.range); rows(data.intervals, v => { role(v); numbers(v, ["from", "to"]); }); rows(data.points, v => { role(v); numbers(v, ["at"]); }); break;
    case "force": {
      const shape = (v: unknown) => typeof v === "string" ? ({ sphere: "ball", circle: "ball", box: "block", rectangle: "block" } as Record<string, string>)[v] ?? v : v;
      if (typeof data.body === "string") { data.body = { shape: shape(data.body) }; fixes.push("body:shape_string"); }
      if (object(data.body)) { alias(data.body, "shape", ["type"], shape); if (own(data.body, "shape")) data.body.shape = shape(data.body.shape); }
      rows(data.forces, v => { role(v); alias(v, "name", ["label"]); angle(v); });
      if (object(data.motion)) angle(data.motion);
      if (object(data.surface) && data.surface.kind === "incline") angle(data.surface);
      break;
    }
    case "flow": rows(data.steps, v => role(v, false)); break;
    case "graph": rows(data.nodes, v => role(v, false)); break;
    case "tree": {
      // JSON is bounded by the caller; cap traversal too, retaining all data for validation.
      const node = (v: unknown, depth: number) => { if (!object(v) || depth > 4) return; role(v, false); rows(v.children, child => node(child, depth + 1)); };
      node(data.root, 1); break;
    }
    case "timeline": rows(data.events, v => role(v, false)); break;
    case "venn": rows(data.sets, v => role(v, false)); rows(data.overlaps, v => pair(v.sets)); break;
    case "table": rows(data.rows, v => role(v, false)); break;
    case "sketch":
      numbers(data, ["height"]);
      rows(data.shapes, v => {
        role(v, false);
        const keys: Record<string, string[]> = { rect: ["x", "y", "w", "h"], circle: ["cx", "cy", "r"], ellipse: ["cx", "cy", "rx", "ry"], arc: ["cx", "cy", "r", "start", "end"], text: ["x", "y"] };
        if (typeof v.kind === "string" && own(keys, v.kind)) numbers(v, keys[v.kind]);
        if (v.kind === "line" || v.kind === "arrow") { pair(v.from); pair(v.to); }
        if ((v.kind === "polyline" || v.kind === "polygon") && Array.isArray(v.points)) v.points.forEach(pair);
      }); break;
  }
  return { data, errors, fixes };
}
