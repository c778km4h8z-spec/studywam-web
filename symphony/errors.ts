export type SymphonyErrorCode =
  | "missing_workflow_file"
  | "workflow_parse_error"
  | "workflow_front_matter_not_a_map"
  | "template_parse_error"
  | "template_render_error"
  | "unsupported_tracker_kind"
  | "missing_tracker_api_key"
  | "missing_tracker_project_slug"
  | "invalid_codex_command"
  | "linear_api_request"
  | "linear_api_status"
  | "linear_graphql_errors"
  | "linear_unknown_payload"
  | "linear_missing_end_cursor"
  | "invalid_workspace_cwd"
  | "workspace_hook_failed"
  | "workspace_hook_timeout"
  | "codex_not_found"
  | "response_timeout"
  | "turn_timeout"
  | "port_exit"
  | "response_error"
  | "turn_failed"
  | "turn_cancelled"
  | "turn_input_required"
  | "unsupported_tool_call";

export class SymphonyError extends Error {
  readonly code: SymphonyErrorCode;

  constructor(code: SymphonyErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SymphonyError";
    this.code = code;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : JSON.stringify(error);
}

export function errorCode(error: unknown): SymphonyErrorCode | null {
  return error instanceof SymphonyError ? error.code : null;
}
