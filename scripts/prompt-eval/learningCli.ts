import { LEVELS, type Level, type Scenario } from "./learningTypes.ts";

export type Options = { live: boolean; help: boolean; diagrams: boolean; replay?: string; root?: string; out?: string; label: string; only?: string[]; levels: Level[]; repeat: number; maxRounds: number; budget?: number; compare?: string; locale: "zh" | "en" };

export function parseOptions(args: string[]): Options {
  const flags = new Set(["live", "help", "estimate", "diagrams"]);
  const values = new Set(["replay", "root", "out", "label", "only", "levels", "repeat", "max-rounds", "budget-calls", "compare", "locale"]);
  const found = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const name = args[index].slice(2);
    if (!args[index].startsWith("--") || (!flags.has(name) && !values.has(name)) || found.has(name)) throw new Error(`Unknown or repeated option: ${args[index]}`);
    if (flags.has(name)) found.set(name, "true");
    else {
      const value = args[++index];
      if (!value || value.startsWith("--")) throw new Error(`Missing --${name} value`);
      found.set(name, value);
    }
  }
  const integer = (name: string, fallback: number, max: number) => {
    const value = found.has(name) ? Number(found.get(name)) : fallback;
    if (!Number.isInteger(value) || value < 1 || value > max) throw new Error(`Invalid --${name}: integer 1..${max} required`);
    return value;
  };
  const list = (name: string) => found.get(name)?.split(",").map(v => v.trim());
  const levels = list("levels") ?? [...LEVELS];
  if (levels.some(v => !(LEVELS as readonly string[]).includes(v)) || new Set(levels).size !== levels.length) throw new Error("Invalid --levels");
  const only = list("only");
  if (only && (only.some(v => !v) || new Set(only).size !== only.length)) throw new Error("Invalid --only");
  const live = found.has("live");
  const replay = found.get("replay");
  if (live && replay || found.has("estimate") && (live || replay)) throw new Error("Select exactly one of live, replay or estimate");
  if (replay && ["root", "only", "levels", "repeat", "max-rounds", "budget-calls", "diagrams"].some(k => found.has(k))) throw new Error("Replay uses recorded configuration; overrides are forbidden");
  if (live && !found.has("budget-calls")) throw new Error("Live calls are disabled without --budget-calls; separate user authorization is still required");
  if ((live || replay) && !found.has("out")) throw new Error("Live/replay requires an explicit --out directory");
  if (!live && found.has("budget-calls")) throw new Error("--budget-calls is only valid with --live");
  if (found.has("compare") && !live && !replay) throw new Error("--compare requires live or replay results");
  const locale = found.get("locale") ?? "zh";
  if (locale !== "zh" && locale !== "en") throw new Error("--locale must be zh or en");
  return { live, help: found.has("help"), diagrams: found.has("diagrams"), replay, root: found.get("root"), out: found.get("out"), label: found.get("label") || "learning-eval", only, levels: levels as Level[], repeat: integer("repeat", 1, 20), maxRounds: integer("max-rounds", 8, 8), budget: found.has("budget-calls") ? integer("budget-calls", 1, 100_000) : undefined, compare: found.get("compare"), locale };
}

export function selectScenarios(scenarios: Scenario[], only?: string[]): Scenario[] {
  if (!only) return scenarios;
  const unknown = only.filter(id => !scenarios.some(s => s.id === id));
  if (unknown.length) throw new Error(`Unknown scenarios: ${unknown.join(", ")}`);
  return scenarios.filter(s => only.includes(s.id));
}
