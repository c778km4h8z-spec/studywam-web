import { intlLocale } from "../i18n/locale.ts";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import InlineRename from "../ui/InlineRename.tsx";
import { completedTurnCount, turnsFromMessages, type TranscriptMode } from "../ui/workingLineModel.ts";
import {
  HISTORY_TITLE_MAX_LENGTH,
  HISTORY_TYPES,
  fallbackHistoryTitle,
  historyTypeForSession,
  normalizeHistoryTitle,
} from "../history.ts";
import HistorySessionActions from "./HistorySessionActions.tsx";
import { canOpenHistorySession, type HistorySession } from "../history.ts";
import { historyCopy } from "../copy/history.ts";

function formatHistoryTime(value: unknown): string {
  const date = new Date(value as string);
  if (Number.isNaN(date.getTime())) return historyCopy.unknownTime;
  return date.toLocaleString(intlLocale(), {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * 历史消息 → Working Line 转录的消息数组。
 *
 * 历史里存的是 `imageIds`（要异步读 IndexedDB），转录的 `message.imageUrls`
 * 拿不到东西，所以把 imageIds 挂在消息上，由 `renderImages` 去取。
 */
function historyMessagesFor(session: HistorySession | null | undefined, linkedImageIds: string[] = []) {
  const messages = Array.isArray(session?.messages) ? session.messages : [];
  return messages.map((message: unknown, index: number) => {
    const entry = message as Record<string, unknown>;
    const persisted = Array.isArray(entry?.imageIds) ? (entry.imageIds as string[]) : [];
    const imageIds = index === 0 && linkedImageIds.length > 0 ? linkedImageIds : persisted;
    return {
      role: entry?.role === "assistant" ? "assistant" : "user",
      displayText: String(entry?.displayText || ""),
      ...(entry?.generationStatus === "incomplete" ? { generationStatus: "incomplete" } : {}),
      imageIds: imageIds.length ? imageIds : undefined,
    };
  });
}

/**
 * 历史会话的转录模式。
 *
 * 聊天的消息顺序与做题相反（学生先说话、AI 回复），配对方式不同；
 * 轮数统计也必须用同一个模式，否则一问一答的聊天会被算成"未完成一轮"。
 */
function historyTranscriptMode(session: HistorySession | null | undefined): TranscriptMode {
  return historyTypeForSession(session) === HISTORY_TYPES.chat ? "chat" : "solve";
}

/** 历史汇总行用的"N 轮"：只数 completed turns（契约 §C.3）。 */
function historyTurnSummary(session: HistorySession | null | undefined): string {
  const turns = turnsFromMessages(historyMessagesFor(session), historyTranscriptMode(session));
  const completed = completedTurnCount(turns);
  return completed > 0 ? historyCopy.rounds(completed) : historyCopy.noRound;
}

export interface HistorySessionListProps {
  sessions: HistorySession[];
  onRename?: (id: string, title: string) => void;
  onDelete?: (id: string) => unknown;
  onAddToWrongBook?: (session: HistorySession) => unknown;
  addingHistoryId?: string | null;
  isHistoryLinked?: (session: HistorySession) => boolean;
  onContinue?: (session: HistorySession) => void;
  continuingHistoryId?: string | null;
  focusSessionId?: string | null;
  emptyText?: string;
  sessionLabel?: (session: HistorySession) => string;
}

/**
 * History = continuation：点击卡片主体直接进入完整的原始对话，不再有中间
 * "先展开预览、再点继续对话"这一步——这原本就是唯一去处，多一步除了让人多点
 * 一次没有别的作用。删除历史记录不再单独放一个卡片右上角的按钮，跟重命名/
 * 加入错题本一起收进卡片右侧常驻可见的"⋯"菜单（HistorySessionActions），
 * 不依赖 hover，触发按钮和菜单里每一项都自己 stopPropagation，不会误触发
 * 卡片主体的打开动作。
 *
 * summaryOnly（跨设备同步来的摘要，没有完整消息可恢复）或者没有消息的记录，
 * 卡片主体禁用，但菜单仍然可以重命名/删除——这两个操作跟"有没有完整对话"
 * 无关。completed 的会话现在也可以直接点开继续聊：跟 ChatGPT/Claude 的历史
 * 一样，"已结束"不等于"不能再回来"。
 */
export default function HistorySessionList({
  sessions,
  onRename,
  onDelete,
  onAddToWrongBook,
  addingHistoryId,
  isHistoryLinked,
  onContinue,
  continuingHistoryId,
  focusSessionId,
  emptyText,
  sessionLabel,
}: HistorySessionListProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  if (sessions.length === 0) return <p className="msc-empty msc-history-group-empty">{emptyText}</p>;
  return (
    <div className="msc-history-group-list">
      {sessions.map((session) => {
        const linked = isHistoryLinked ? isHistoryLinked(session) : Boolean(session.wrongBookEntryId);
        const adding = addingHistoryId === session.id;
        const title = normalizeHistoryTitle(session.title) || fallbackHistoryTitle(session.problem);
        const canOpen = canOpenHistorySession(session);
        const isRenaming = renamingId === session.id;
        return (
          <div
            key={String(session.id)}
            className={`msc-history-item${focusSessionId === session.id ? " is-focused" : ""}`}
          >
            {isRenaming ? (
              <div className="msc-history-summary is-renaming">
                <InlineRename
                  value={title}
                  editing
                  onRequestClose={() => setRenamingId(null)}
                  ariaLabel={historyCopy.renameLabel(title)}
                  maxLength={HISTORY_TITLE_MAX_LENGTH}
                  normalizeValue={normalizeHistoryTitle}
                  onSave={(nextTitle: string) => onRename?.(String(session.id), nextTitle)}
                />
              </div>
            ) : (
              <button
                type="button"
                className="msc-history-summary msc-history-card-open"
                disabled={!canOpen}
                title={canOpen ? undefined : historyCopy.summaryOnly}
                onClick={() => onContinue?.(session)}
              >
                <span className="msc-history-summary-content">
                  <span className="msc-history-title">{title}</span>
                  {sessionLabel?.(session) && <span className="msc-notebook-history-label">{sessionLabel(session)}</span>}
                  <span className="msc-meta">
                    {/* 契约 §C.3：只统计 completed turns，不把单条 message 数量称为"轮" */}
                    {historyCopy.meta(formatHistoryTime(session.createdAt || session.updatedAt), historyTurnSummary(session))}
                    {session.hadImage
                      ? linked
                        ? historyCopy.imageLinked
                        : session.summaryOnly
                          ? historyCopy.imageElsewhere
                          : historyCopy.imageNotKept
                      : ""}
                  </span>
                </span>
                {continuingHistoryId === session.id && (
                  <Loader2 size={14} className="msc-spin" aria-hidden="true" />
                )}
              </button>
            )}
            <HistorySessionActions
              title={title}
              linked={linked}
              onRename={() => setRenamingId(String(session.id))}
              onAddToWrongBook={linked ? undefined : () => onAddToWrongBook?.(session)}
              addingToWrongBook={adding}
              onDelete={() => void onDelete?.(String(session.id))}
              triggerAriaLabel={historyCopy.moreActions(title)}
            />
          </div>
        );
      })}
    </div>
  );
}
