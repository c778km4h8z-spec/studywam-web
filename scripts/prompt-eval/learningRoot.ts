import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LEGACY_APP_INSTRUCTIONS } from "../../shared/appNote.ts";
import type { Scenario } from "./learningTypes.ts";

export type ModuleLoader = (path: string) => Promise<Record<string, any>>;

/** Load only prompts and client notes from --root; evaluator and provider stay fixed. */
export async function loadTeachingRoot(root: string, scenarios: Scenario[], diagrams: boolean, load: ModuleLoader = path => import(pathToFileURL(join(root, path)).href), exists: (path: string) => boolean = path => existsSync(join(root, path))) {
  const prompts = await load("cloudflare/compat/_lib/study-prompts.js");
  const firstTurn = exists("src/solve/firstTurnPrompt.ts") ? await load("src/solve/firstTurnPrompt.ts") : null;
  const history = firstTurn ? null : await load("src/history.ts");
  const teacherSystems: Record<string, string> = {};
  for (const scenario of scenarios) {
    const system = prompts.getStudySystemPrompt(scenario.subject, "solve", scenario.stage, { diagramsEnabled: diagrams, locale: "zh" });
    if (typeof system !== "string" || !system.trim()) throw new Error(`Missing teaching prompt for ${scenario.subject}/${scenario.stage}`);
    teacherSystems[`${scenario.subject}:${scenario.stage}`] = system;
  }
  const firstTurnNote = firstTurn ? firstTurn.solveFirstTurnNote() : `${LEGACY_APP_INSTRUCTIONS[0]}\n\n${history!.HISTORY_TITLE_INSTRUCTION}`;
  if (typeof firstTurnNote !== "string" || !firstTurnNote.trim() || !firstTurn && typeof history!.HISTORY_TITLE_INSTRUCTION !== "string") throw new Error("Missing first-turn instructions in root");
  return { teacherSystems, firstTurnNote };
}
