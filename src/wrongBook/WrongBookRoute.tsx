import type { ComponentProps, ReactElement } from "react";
import WrongBookPage from "./WrongBookPage.tsx";

/**
 * Phase 5：/wrong-book 的 route mount。
 *
 * 这一层只做两件事：
 *  1. 把错题本挂到 React Router 上，由 route 决定它什么时候可见；
 *  2. 用一个窄 adapter 接收跨 feature 动作，而不是把整个 App runtime 传进来。
 *
 * 页面数据（entries / 图片 / entitlement）仍然来自 account runtime，本文件不持有
 * 任何账号级状态，也不复制 StudyDataProvider。
 */
type RouteProps = Record<string, unknown>;

export interface WrongBookRouteActions {
  /** 错题本 → 做题：去重做这道错题。 */
  redoEntry: (entry: unknown) => void;
  /** Practice → 做题：直接做这道生成题。 */
  /** 与页面声明的回调类型一致，页面拿到的题目形状就是这里接收的形状。 */
  startGeneratedQuestion: ComponentProps<typeof WrongBookPage>["onStartGeneratedQuestion"];
  /** Practice → 错题本：把生成题存成错题条目。 */
  addGeneratedQuestion: (payload: unknown) => Promise<unknown>;
  /** 错题本 → 学习卡片：确认这次选中的卡片来源。 */
  confirmCardSelection: () => void;
  /** 错题本 → 学习卡片：放弃这次选择，回到上一次的来源。 */
  cancelCardSelection: () => void;
  /** 错题本 → W07 统一复习队列。 */
  openReview: () => void;
}

export type WrongBookRouteProps = RouteProps & {
  actions: WrongBookRouteActions;
};

export default function WrongBookRoute({ actions, ...props }: WrongBookRouteProps) {
  const Page = WrongBookPage as unknown as (props: RouteProps) => ReactElement;
  return (
    <Page
      {...props}
      openForRedo={actions.redoEntry}
      onStartGeneratedQuestion={actions.startGeneratedQuestion}
      onAddGeneratedQuestion={actions.addGeneratedQuestion}
      onConfirmCardSelection={actions.confirmCardSelection}
      onCancelCardSelection={actions.cancelCardSelection}
      onOpenReview={actions.openReview}
    />
  );
}
