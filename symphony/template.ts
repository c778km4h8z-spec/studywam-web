import { Liquid } from "liquidjs";
import { SymphonyError } from "./errors.ts";
import type { Issue } from "./types.ts";

const engine = new Liquid({
  strictVariables: true,
  strictFilters: true,
  ownPropertyOnly: true,
});

export async function renderPrompt(template: string, issue: Issue, attempt: number | null): Promise<string> {
  let parsed;
  try {
    parsed = engine.parse(template);
  } catch (error) {
    const code = /undefined filter/i.test(error instanceof Error ? error.message : String(error))
      ? "template_render_error"
      : "template_parse_error";
    const message = code === "template_render_error"
      ? `Prompt template could not be rendered for ${issue.identifier}`
      : `Prompt template could not be parsed for ${issue.identifier}`;
    throw new SymphonyError(code, message, { cause: error });
  }
  try {
    return await engine.render(parsed, { issue, attempt });
  } catch (error) {
    throw new SymphonyError("template_render_error", `Prompt template could not be rendered for ${issue.identifier}`, { cause: error });
  }
}
