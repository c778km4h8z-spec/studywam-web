import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  storageFailed: "未能保存本次请求，请检查本机存储后重试。请求尚未发送。",
  stopped: "本次回复已停止，返回页面时不会重新显示。",
  pending: "回复仍在处理中，回来后会接续原任务。",
  expired: "原任务已超过恢复期限，请检查历史记录后重新提问。",
  invalid: "原任务回执不完整，请稍后接续同一任务。",
  unavailable: "后台回复暂不可用，请稍后再试。尚未启动新的回答。",
  failed: "原任务未能完成，请检查错误提示。",
  retryFailedConfirm: "原任务已失败。重新生成将创建一个新任务，可能再次使用额度。确认重试吗？",
  timeout: "原任务仍待确认，请稍后返回查询。",
  stoppedAfterStart: "已停止接收本次回复。模型请求已开始，后台可能继续完成，并按原任务结算一次。",
  stoppedPending: "已停止接收本次回复，服务端取消仍待确认。联网后会继续发送取消请求。",
} as const;
const en: CopyShape<typeof zh> = {
  storageFailed: "This request could not be saved. Check your device storage and retry. It has not been sent.",
  stopped: "This reply was stopped and will not reappear when you return.",
  pending: "Your reply is being prepared. Returning will resume the same task.",
  expired: "The original task has passed its recovery deadline. Check your history before asking again.",
  invalid: "The original task receipt is incomplete. Try resuming the same task later.",
  unavailable: "Background replies are unavailable. Try again later. No new answer has started.",
  failed: "The original task could not finish. Check the error message.",
  retryFailedConfirm: "The original task failed. Generating again creates a new task and may use more credits. Retry?",
  timeout: "The original task is still pending. Return later to check it.",
  stoppedAfterStart: "This reply will no longer be delivered. The model request has started and may finish in the background, with one settlement for the original task.",
  stoppedPending: "This reply will no longer be delivered. Server cancellation is still pending and will be retried when online.",
};
export const replyRecoveryCopy = pickCopy("replyRecovery", { zh, en });
