import type { TeacherFollowUp } from "../../shared/teacherTools.ts";
import { pathForTab } from "../navigation.ts";

/**
 * Where a follow-up button goes. Existing pages only: report, shelf cards, shelf practice, a notebook, or the review page.
 * Cards use ?tab=cards. A notebook without an id opens the shelf. open_review opens /review, which hands over to the teacher page and starts the review there (F19 R3).
 */
export function teacherFollowUpTarget(item: TeacherFollowUp): { pathname: string; search: string } {
  switch (item.kind) {
    case "open_report":
      return { pathname: pathForTab("report"), search: "" };
    case "open_cards":
      return { pathname: pathForTab("notebooks"), search: "?tab=cards" };
    case "open_practice":
      return { pathname: pathForTab("notebooks"), search: "" };
    case "open_shelf":
      return {
        pathname: item.notebookId ? `${pathForTab("notebooks")}/${encodeURIComponent(item.notebookId)}` : pathForTab("notebooks"),
        search: "",
      };
    case "open_review":
      return { pathname: pathForTab("review"), search: "" };
  }
}
