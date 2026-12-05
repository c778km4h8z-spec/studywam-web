import HistorySessionList from "../history/HistorySessionList.tsx";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";
import { notebookConversations } from "./notebookStudyView.ts";
import type { NotebookStudyRouteData } from "./types.ts";
import type { Notebook } from "../notebooks/notebookModel.ts";

export function NotebookStudyUpgrade({ onOpenSubscription }: { onOpenSubscription: () => void }) {
  return <div className="msc-notebook-study-upgrade">
    <h2>{copy.upgradeTitle}</h2><p>{copy.upgradeBody}</p>
    <button type="button" className="msc-btn msc-btn-secondary" onClick={onOpenSubscription}>{copy.upgrade}</button>
  </div>;
}

export default function NotebookConversations({ notebook, study, onStart }: {
  notebook: Notebook; study: NotebookStudyRouteData; onStart: () => void;
}) {
  const sessions = notebookConversations(study.historySessions, notebook.id);
  return <section className="msc-notebook-conversations" aria-label={copy.conversations}>
    {study.canStudy ? <div className="msc-notebook-study-lead">
      <p className="msc-meta">{copy.conversationsHint}</p>
      <button type="button" className="msc-btn msc-btn-primary" onClick={onStart}>{copy.study}</button>
    </div> : <><NotebookStudyUpgrade onOpenSubscription={study.onOpenSubscription} />{sessions.length > 0 && <p className="msc-meta">{copy.readOnlyHint}</p>}</>}
    <HistorySessionList sessions={sessions} onContinue={study.onContinue} continuingHistoryId={study.continuingHistoryId}
      emptyText={study.canStudy ? copy.conversationsEmpty : ""}
      sessionLabel={session => typeof session.studyMode === "string" && Object.hasOwn(copy.modes, session.studyMode) ? copy.modes[session.studyMode as keyof typeof copy.modes] : ""} />
  </section>;
}
