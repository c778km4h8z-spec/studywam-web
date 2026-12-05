import { notebookStudyEnabled } from "../../shared/runtimeFlags.ts";

/** Build-time opt-in; server admission still owns permission and its own flag. */
export const notebookStudyUiEnabled = notebookStudyEnabled({
  NOTEBOOK_STUDY_ENABLED: import.meta.env.VITE_NOTEBOOK_STUDY_ENABLED,
});
