import type { ComponentProps, ReactElement } from "react";
import FlashcardsPage from "./FlashcardsPage.tsx";

/**
 * Phase 5：/cards 的 route mount。
 *
 * 跟 WrongBookRoute 对称：只负责把学习卡片挂到 React Router 上，并用一个窄
 * adapter 接收跨 feature 动作。卡片数据、SM-2 复习算法、持久化格式都不在这里，
 * 仍由 account runtime / StudyDataProvider 负责。
 */
type RouteProps = Record<string, unknown>;

export interface CardsRouteActions {
  /** 学习卡片 → 错题本：去挑选生成卡片用的错题。 */
  chooseCardSources: (eligibleEntryIds?: readonly string[], notebookId?: string) => void;
  /** 书本多选 → 学习卡片：直接确认所选错题为生成来源。 */
  useSelectedCardSources: (entryIds: readonly string[], notebookId?: string) => void;
  /** 保存 AI 生成的卡片。 */
  /** 与页面声明的回调类型一致。 */
  saveGeneratedCards: ComponentProps<typeof FlashcardsPage>["onSaveGenerated"];
  /** 学习卡片 → W07 统一复习队列。 */
  openReview: () => void;
}

export type CardsRouteProps = RouteProps & {
  actions: CardsRouteActions;
};

export default function CardsRoute({ actions, ...props }: CardsRouteProps) {
  const Page = FlashcardsPage as unknown as (props: RouteProps) => ReactElement;
  return (
    <Page
      {...props}
      onChooseCardSources={actions.chooseCardSources}
      onSaveGenerated={actions.saveGeneratedCards}
      onOpenReview={actions.openReview}
    />
  );
}
