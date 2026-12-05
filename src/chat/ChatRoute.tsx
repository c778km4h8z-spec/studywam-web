import type { ReactElement } from "react";
import ChatPage from "./ChatPage.tsx";

/**
 * Phase 6：/chat 的 route mount。
 *
 * 只负责把聊天页挂到 React Router 上，并用一个窄 adapter 接收跨 feature 动作。
 *
 * 对话线本身（useChatThread）不在这里：它必须比这个 route 活得久，否则发起请求
 * 后离开 /chat 再回来，对话和在途请求都会没。所以 thread 仍由 App 这一层持有，
 * 本组件只是它的视图。
 */
type RouteProps = Record<string, unknown>;

export interface ChatRouteActions {
  /** 聊天 → 订阅页。 */
  openSubscription: () => void;
  /** 选择这一轮要附带的图片。 */
  selectImages: (files: File[]) => void | Promise<void>;
  /** 移掉已选的第 index 张图片。 */
  removeImage: (index: number) => void;
}

export type ChatRouteProps = RouteProps & {
  actions: ChatRouteActions;
};

export default function ChatRoute({ actions, ...props }: ChatRouteProps) {
  const Page = ChatPage as unknown as (props: RouteProps) => ReactElement;
  return (
    <Page
      {...props}
      onOpenSubscription={actions.openSubscription}
      onSelectImages={actions.selectImages}
      onRemoveImage={actions.removeImage}
    />
  );
}
