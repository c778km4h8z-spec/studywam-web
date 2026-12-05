/** Persisted notebook placement is independent of a notebook's mutable name. */
export const NOTEBOOK_STUDY_MODES = ["preview", "learn", "review", "practice", "ask"] as const;
export type NotebookStudyMode = typeof NOTEBOOK_STUDY_MODES[number];
export type NotebookStudyPlacement = { notebookId?: string | null; studyMode?: NotebookStudyMode | null };

export function validNotebookStudyPlacement(value: unknown): value is NotebookStudyPlacement {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const placement = value as Record<string, unknown>;
  const keys = Object.keys(placement);
  return keys.length > 0 && keys.every(key => key === "notebookId" || key === "studyMode")
    && (!Object.hasOwn(placement, "notebookId") || placement.notebookId === null || validNotebookStudyId(placement.notebookId))
    && (!Object.hasOwn(placement, "studyMode") || placement.studyMode === null || isNotebookStudyMode(placement.studyMode));
}

export function isNotebookStudyMode(value: unknown): value is NotebookStudyMode {
  return typeof value === "string" && NOTEBOOK_STUDY_MODES.some(mode => mode === value);
}

export function validNotebookStudyId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
}

/** Missing means an older writer did not know the field; null explicitly clears it. */
export function preserveNotebookStudyPlacement<T extends Record<string, unknown>>(
  current: Record<string, unknown> | null | undefined, incoming: T,
): T {
  if (!current || (current.id && incoming.id && current.id !== incoming.id)) return incoming;
  const result = { ...incoming };
  for (const key of ["notebookId", "studyMode"] as const) {
    if (!Object.hasOwn(incoming, key) && Object.hasOwn(current, key)) {
      // Do not carry a mode from one explicitly selected notebook to another.
      if (key === "studyMode" && Object.hasOwn(incoming, "notebookId") && incoming.notebookId !== current.notebookId) continue;
      Object.assign(result, { [key]: current[key] });
    }
  }
  return result;
}
