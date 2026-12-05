import type { HistorySession } from "../history.ts";

// 持久化辅助函数按名读取的历史会话字段；比 history.ts 的公共类型窄，
// 不改公共类型，只在 App 这一层声明。
// 本地存储里的历史会话在保存时一定带 id / createdAt，云端摘要恢复的也用 localId
// 作为 id；公共 HistorySession 没有声明这些字段，App 按实际读取的字段补上。
// 只是类型声明，不改变运行时数据。
export type StoredHistorySession = HistorySession & {
  id: string;
  createdAt: string;
  subject?: string;
  wrongBookEntryId?: string | null;
};

export type PersistableHistorySession = {
  id?: string;
  cloudCanonical?: boolean;
  hadImage?: boolean;
  // 两种历史会话写回来的图片引用表形状不同，统一按 unknown 收，读的时候再收窄
  persistedMessageImageIds?: unknown;
  // 做题/讲题两种历史会话都走这两个辅助函数，messages 只按元素取 imageIds
  messages?: unknown[];
  [key: string]: unknown;
};

