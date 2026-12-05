import Squiggle from "../ui/Squiggle.tsx";
import "../paper-utility.css";
import { useEffect, useState, type ComponentType } from "react";
import { historyMatchesQuery, recentHistory } from "../history.ts";
import SearchBox from "../SearchBox.tsx";
import Pagination from "../ui/Pagination.tsx";
import usePagedSection from "../ui/usePagedSection.ts";
import ConversationSyncStatus from "../cloud/ConversationSyncStatus.tsx";
import type { HistorySession } from "../history.ts";
import type { HistorySessionListProps } from "./HistorySessionList.tsx";
import { historyCopy } from "../copy/history.ts";
import { displayTerm } from "../i18n/terms.ts";

const HISTORY_PAGE_SIZE = 10;
const HISTORY_VIEW_ALL = "all";

interface HistoryPageProps {
  SUBJECTS: Record<string, { label: string }>;
  subject: string;
  historySessions: HistorySession[];
  handleClearHistory: () => void;
  localStorageError?: string;
  historyReady?: boolean;
  subjectSolveHistory: HistorySession[];
  subjectExplainHistory: HistorySession[];
  chatHistory?: HistorySession[];
  HISTORY_TYPE_LABELS: Record<string, string>;
  handleDeleteHistory?: (id: string) => void;
  onRenameHistory?: (id: string, title: string) => void;
  handleAddHistoryToWrongBook?: (session: HistorySession) => void;
  addingHistoryId?: string | null;
  isHistoryLinked?: (session: HistorySession) => boolean;
  onContinueHistorySession?: (session: HistorySession) => void;
  continuingHistoryId?: string | null;
  focusSessionId?: string;
  focusSearchRequested?: boolean; onSearchFocused?:()=>void;
  // 由 App 注入真实组件，测试里可以换成只渲染标记的 stub（见 history-route-render）。
  HistorySessionList: ComponentType<HistorySessionListProps>;
  sessionLabel?: HistorySessionListProps["sessionLabel"];
}

export default function HistoryPage({
  SUBJECTS,
  subject,
  historySessions,
  handleClearHistory,
  localStorageError,
  historyReady,
  subjectSolveHistory,
  subjectExplainHistory,
  chatHistory = [],
  HISTORY_TYPE_LABELS,
  handleDeleteHistory,
  onRenameHistory,
  handleAddHistoryToWrongBook,
  addingHistoryId,
  isHistoryLinked,
  onContinueHistorySession,
  continuingHistoryId,
  focusSessionId = "",
  focusSearchRequested, onSearchFocused,
  HistorySessionList,
  sessionLabel,
}: HistoryPageProps) {
  const [historyQuery, setHistoryQuery] = useState("");
  useEffect(()=>{
    if(!focusSearchRequested)return;
    const input=document.getElementById("history-search-input");
    if(input){input.focus();onSearchFocused?.();}
  },[focusSearchRequested,onSearchFocused]);
  const [historyView, setHistoryView] = useState(HISTORY_VIEW_ALL);
  const hasHistoryQuery = historyQuery.trim().length > 0;
  const visibleSolveHistory = subjectSolveHistory.filter((session) => historyMatchesQuery(session, historyQuery));
  const visibleExplainHistory = subjectExplainHistory.filter((session) => historyMatchesQuery(session, historyQuery));
  // 聊天记录不属于任何学科，所以它在每个学科下都是同一份，不参与学科过滤。
  const visibleChatHistory = chatHistory.filter((session) => historyMatchesQuery(session, historyQuery));
  // 两个列表是父组件按类型拆好的；综合视图再按最近更新时间合并，避免把
  // 所有做题记录堆在前面、所有讲题记录堆在后面，失去真实的时间顺序。
  const visibleHistory = recentHistory([...visibleSolveHistory, ...visibleExplainHistory, ...visibleChatHistory]);
  const visibleHistoryCount = visibleHistory.length;
  const selectedHistory = historyView === HISTORY_VIEW_ALL
    ? visibleHistory
    : historyView === "solve"
      ? visibleSolveHistory
      : historyView === "chat"
        ? visibleChatHistory
        : visibleExplainHistory;
  const historyPage = usePagedSection(
    selectedHistory,
    HISTORY_PAGE_SIZE,
    `${historyView}|${historyQuery.trim()}`,
  );
  const selectedHistoryLabel = historyView === HISTORY_VIEW_ALL
    ? historyCopy.all
    : historyView === "solve"
      ? HISTORY_TYPE_LABELS.solve
      : historyView === "chat"
        ? HISTORY_TYPE_LABELS.chat
        : HISTORY_TYPE_LABELS.explain;
  const selectedHistoryEmptyText = hasHistoryQuery
    ? historyCopy.noMatch(selectedHistoryLabel)
    : historyView === HISTORY_VIEW_ALL
      ? historyCopy.emptyAll(displayTerm(SUBJECTS[subject].label))
      : historyView === "solve"
        ? historyCopy.emptySolve(displayTerm(SUBJECTS[subject].label))
        : historyView === "chat"
          ? historyCopy.emptyChat
          : historyCopy.emptyExplain(displayTerm(SUBJECTS[subject].label));

  return (
    <div className="paper-utility-page paper-history-page">
      <ConversationSyncStatus />
      <SearchBox
        id="history-search-input"
        label={historyCopy.searchLabel}
        value={historyQuery}
        onChange={(event) => setHistoryQuery(event.target.value)}
        onClear={() => setHistoryQuery("")}
        placeholder={historyCopy.searchPlaceholder}
        resultText={hasHistoryQuery ? historyCopy.searchResults(visibleHistoryCount) : ""}
      />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div className="paper-utility-page paper-history-page">
          <p className="msc-label" style={{ margin: 0 }}>
            {historyCopy.heading(displayTerm(SUBJECTS[subject].label))}
          </p>
          <p className="msc-meta" style={{ margin: "4px 0 0" }}>{historyCopy.limit}</p>
        </div>
        {historySessions.length > 0 && (
          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={handleClearHistory}>
            {historyCopy.clear}
          </button>
        )}
      </div>

      {localStorageError && <p className="msc-error-msg">{localStorageError}</p>}
      {!historyReady ? (
        <p className="msc-empty">{historyCopy.loading}</p>
      ) : (
        <div className="msc-history-content">
          <div className="msc-history-view-tabs" role="tablist" aria-label={historyCopy.typesLabel}>
            {[
              { key: HISTORY_VIEW_ALL, label: historyCopy.all, count: visibleHistoryCount },
              { key: "solve", label: HISTORY_TYPE_LABELS.solve, count: visibleSolveHistory.length },
              { key: "explain", label: HISTORY_TYPE_LABELS.explain, count: visibleExplainHistory.length },
              { key: "chat", label: HISTORY_TYPE_LABELS.chat, count: visibleChatHistory.length },
            ].map((item) => {
              const active = historyView === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`msc-history-view-tab${active ? " active" : ""}`}
                  onClick={() => setHistoryView(item.key)}
                >
                  <span>{item.label}</span>
                  <span className="msc-history-view-count">{item.count}</span>
                </button>
              );
            })}
          </div>

          <section className="msc-history-group" aria-labelledby="selected-history-heading">
            <h2 id="selected-history-heading" className="msc-history-group-title">
              {selectedHistoryLabel}
              <span>{selectedHistory.length}</span><Squiggle width={100}/>
            </h2>
            <HistorySessionList
              sessions={historyPage.items}
              onRename={onRenameHistory}
              onDelete={handleDeleteHistory}
              onAddToWrongBook={handleAddHistoryToWrongBook}
              addingHistoryId={addingHistoryId}
              isHistoryLinked={isHistoryLinked}
              onContinue={onContinueHistorySession}
              continuingHistoryId={continuingHistoryId}
              focusSessionId={focusSessionId}
              emptyText={selectedHistoryEmptyText}
              sessionLabel={sessionLabel}
            />
            <Pagination
              label={selectedHistoryLabel}
              idPrefix={`history-${historyView}`}
              page={historyPage.page}
              pageCount={historyPage.pageCount}
              onChange={historyPage.setPage}
            />
          </section>
        </div>
      )}
    </div>
  );
}
