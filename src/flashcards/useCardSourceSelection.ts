import { useCallback, useEffect, useReducer } from "react";

/**
 * 「用错题生成卡片」的来源选择。
 *
 * 这份 state 横跨两个 route：勾选发生在 /wrong-book，使用发生在 /cards，所以它
 * 必须活在两个 route 之上。Phase 5 只是把它的代码搬到 flashcards feature 下面，
 * 仍然由 App 调用，语义与生命周期保持原样：
 *  - 换科目整体清空（跨科目一起生成没有意义，AI 也拿不到统一学科语境）；
 *  - 离开选题模式时草稿回退到上一次正式确认的选择，正式选择不受影响；
 *  - 在两个页面之间来回走不会清空已确认的来源。
 *
 * 状态迁移写成纯 reducer，便于在没有 DOM 的测试里直接断言这些语义。
 */

export interface CardSourceState {
  /** 已确认的来源：学习卡片页面真正拿去生成的那一组。 */
  sourceIds: string[];
  /** 选题模式里的临时勾选。 */
  draftIds: string[];
  pickMode: boolean;
}

export type CardSourceAction =
  | { type: "resetForSubject" }
  | { type: "beginPick"; keepId: (id: string) => boolean }
  | { type: "setDraft"; ids: string[] | ((current: string[]) => string[]) }
  | { type: "select"; ids: string[] }
  | { type: "commit" }
  | { type: "cancel" };

export const INITIAL_CARD_SOURCE_STATE: CardSourceState = Object.freeze({
  sourceIds: [],
  draftIds: [],
  pickMode: false,
});

export function cardSourceReducer(state: CardSourceState, action: CardSourceAction): CardSourceState {
  switch (action.type) {
    case "resetForSubject":
      return { sourceIds: [], draftIds: [], pickMode: false };
    case "beginPick":
      return {
        ...state,
        draftIds: state.draftIds.filter((id) => action.keepId(id)),
        pickMode: true,
      };
    case "setDraft":
      return {
        ...state,
        draftIds: typeof action.ids === "function" ? action.ids(state.draftIds) : action.ids,
      };
    case "select":
      return { sourceIds: action.ids, draftIds: action.ids, pickMode: false };
    case "commit":
      return { ...state, sourceIds: state.draftIds, pickMode: false };
    // 取消，以及导航离开错题本时的收尾，都是同一件事：草稿回退到已确认的来源。
    case "cancel":
      return { ...state, draftIds: state.sourceIds, pickMode: false };
    default:
      return state;
  }
}

export interface CardSourceSelection extends CardSourceState {
  setDraftIds: (ids: string[] | ((current: string[]) => string[])) => void;
  /** 直接使用一组已确认的来源，不经过跨页面草稿选择。 */
  selectSourceIds: (ids: string[]) => void;
  /** 进入错题本选题模式；只保留仍然可见的候选 id。 */
  beginPick: (keepId: (id: string) => boolean) => void;
  /** 确认这次选择：草稿成为正式来源。 */
  commitDraft: () => void;
  /** 放弃这次选择：草稿回退到正式来源。 */
  cancelDraft: () => void;
  /** 导航离开错题本时的收尾，跟"取消"同义，只是不由用户显式点击。 */
  exitPickMode: () => void;
}

export default function useCardSourceSelection({ subject }: { subject: string }): CardSourceSelection {
  const [state, dispatch] = useReducer(cardSourceReducer, INITIAL_CARD_SOURCE_STATE);

  useEffect(() => {
    dispatch({ type: "resetForSubject" });
  }, [subject]);

  const setDraftIds = useCallback(
    (ids: string[] | ((current: string[]) => string[])) => dispatch({ type: "setDraft", ids }),
    [],
  );
  const beginPick = useCallback(
    (keepId: (id: string) => boolean) => dispatch({ type: "beginPick", keepId }),
    [],
  );
  const selectSourceIds = useCallback((ids: string[]) => dispatch({ type: "select", ids }), []);
  const commitDraft = useCallback(() => dispatch({ type: "commit" }), []);
  const cancelDraft = useCallback(() => dispatch({ type: "cancel" }), []);

  return {
    ...state,
    setDraftIds,
    selectSourceIds,
    beginPick,
    commitDraft,
    cancelDraft,
    exitPickMode: cancelDraft,
  };
}
