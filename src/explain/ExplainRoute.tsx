import type { ReactElement } from "react";
import ExplainPage from "./ExplainPage.tsx";
import type { QuotedReplyReference } from "../../shared/quotedReply.ts";

/**
 * Phase 6：/explain 的 route mount。
 *
 * 会话本身（useExplainSession）不在这里：它必须比这个 route 活得久，否则发起
 * 检查后离开 /explain 再回来，反馈、追问和在途请求都会没。本组件只是它的视图，
 * 外加一个窄 adapter 承接跨 feature 动作。
 */
type RouteProps = Record<string, unknown>;

export interface ExplainRouteActions {
  /** 发起一次讲题检查。 */
  check: () => void | Promise<void>;
  /** 中止这一轮等待（服务端那次调用本来就会算完）。 */
  stop: () => void;
  /** 追问一句。 */
  followUp: (text: string, quote?: QuotedReplyReference) => void | Promise<void>;
  /** 勾选 / 取消"这道题已弄懂"。 */
  toggleSessionCompleted: () => void;
  /** 选择这次检查要附带的图片。 */
  selectImages: (files: File[]) => void | Promise<void>;
  /** 讲题检查 → 书本：把漏掉的关键点记成一道错题。 */
  saveMissedPoint: (missedPoint: string) => Promise<unknown>;
}

export type ExplainRouteProps = RouteProps & {
  actions: ExplainRouteActions;
};

export default function ExplainRoute({ actions, ...props }: ExplainRouteProps) {
  const Page = ExplainPage as unknown as (props: RouteProps) => ReactElement;
  return (
    <Page
      {...props}
      handleCheckExplain={actions.check}
      onStopExplain={actions.stop}
      handleExplainFollowUp={actions.followUp}
      onToggleExplainSessionCompleted={actions.toggleSessionCompleted}
      handleExplainImageSelect={actions.selectImages}
      saveExplainMissedPoint={actions.saveMissedPoint}
    />
  );
}
