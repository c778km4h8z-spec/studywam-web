import type { EditNodeAnnotation } from "../study/nodeAnnotation.ts";
import type { ReactElement } from "react";
import SolvePage from "./SolvePage.tsx";

/**
 * Phase 7：/ 的 route mount。
 *
 * 做题会话（useSolveSession）和拆题队列
 * 都不在这里：它们必须比这个 route 活得久，否则发起请求后离开首页再回来，对话、
 * 在途请求、重试上下文和后台任务都会没。本组件只是它们的视图，外加一个窄 adapter
 * 承接跨 feature 动作。
 */
type RouteProps = Record<string, unknown>;

export interface SolveRouteActions {
  /** 发一轮对话。 */
  runTurn: (...args: any[]) => void | Promise<void>;
  /** 中止这一轮等待（服务端那次调用本来就会算完）。 */
  stopGenerating: () => void;
  /** 上一轮失败后按同样的上下文重发。 */
  retry: () => void | Promise<void>;
  setNodeAnnotation: EditNodeAnnotation;
  /** 开始新一题：清空题干、图片、对话和后台任务。 */
  reset: () => void;
  /** 选择这一题要用的图片。 */
  selectProblemImages: (files: File[]) => void | Promise<void>;
  /** 追问时补充图片。 */
  selectChatImages: (files: File[]) => void | Promise<void>;
  /** 结束 / 继续本题；不改变掌握状态或复习评分。 */
  toggleSessionCompleted: () => void | Promise<boolean>;
  /** 做题 → 错题本：记录本次复习结果，并结束这条会话。 */
  finishRedoReview: (id: string, quality: number) => void | Promise<unknown>;
  /** 做题 → 错题本：手动记一道。 */
  addEntry: (...args: any[]) => Promise<unknown>;
  /** 本题结束页 → 带着本题上下文进入讲题检查。 */
  openExplain: () => void;
  /** F20 H5b：老师回复下的错题清单里挑一道题，在同一个对话里接着讲（参数是哪条回复、哪道题）。 */
  selectHomeworkIssue: (pick: { messageId: string; issueId: string }) => void | Promise<void>;
  /** F20 H5b：给这份清单点「都没错，是我做对了」。 */
  sendHomeworkFeedback: (messageId: string) => void;
  /** 查错停在「暂时查不到」时，再查一次。 */
  retryHomeworkCheck?: () => void;
  /** 从拆出来的题目清单里挑一道。 */
  selectPendingQuestion: (question: unknown) => void | Promise<void>;
  /** 保存用户在拆题清单里确认的题目选择。 */
  setPendingQuestionSelection: (ids: string[]) => void;
  /** 用户确认选择后，开始检查所选题目中的下一道。 */
  startSelectedQuestions: (ids?: string[]) => void | Promise<void>;
  /** 把整页当成一道题处理。 */
  treatPendingAsSingle: () => void | Promise<void>;
  /** 退回拆题清单。 */
  backToQuestionList: () => void;
  /** 错题本 = retrieval practice：这道题名下是否有可续的旧会话（次级操作是否要露出）。 */
  hasResumableRedoSession: (entryId: string) => boolean;
  /** 次级操作：打开这道错题名下那条可续的完整旧对话。 */
  viewFullRedoConversation: (entry: unknown) => void | Promise<void>;
}

export type SolveRouteProps = RouteProps & {
  actions: SolveRouteActions;
};

export default function SolveRoute({ actions, ...props }: SolveRouteProps) {
  const Page = SolvePage as unknown as (props: RouteProps) => ReactElement;
  return (
    <Page
      {...props}
      runTurn={actions.runTurn}
      onStopGenerating={actions.stopGenerating}
      retryAssistantReply={actions.retry}
      onEditNodeAnnotation={actions.setNodeAnnotation}
      resetSolve={actions.reset}
      handleImageSelect={actions.selectProblemImages}
      handleChatImageSelect={actions.selectChatImages}
      onToggleSessionCompleted={actions.toggleSessionCompleted}
      onOpenExplain={actions.openExplain}
      onFinishRedoReview={actions.finishRedoReview}
      addEntry={actions.addEntry}
      onSelectHomeworkIssue={actions.selectHomeworkIssue}
      onHomeworkFeedback={actions.sendHomeworkFeedback}
      onHomeworkRetry={actions.retryHomeworkCheck}
      onSelectPendingQuestion={actions.selectPendingQuestion}
      onPendingQuestionSelection={actions.setPendingQuestionSelection}
      onStartSelectedQuestions={actions.startSelectedQuestions}
      onTreatPendingAsSingle={actions.treatPendingAsSingle}
      onBackToQuestionList={actions.backToQuestionList}
      hasResumableRedoSession={actions.hasResumableRedoSession}
      onViewFullRedoConversation={actions.viewFullRedoConversation}
    />
  );
}
