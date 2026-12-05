import { teammatesCopy as copy } from "../copy/teammates.ts";

/** Display name of an AI role: its configured name, else "teacher" or a generic "AI teammate". */
export function teammateName(id: string, named?: Partial<Record<string, { name: string } | undefined>>): string {
  return named?.[id]?.name || (id === "teacher" ? copy.teacher : copy.unnamed);
}
