import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  title: "注销账号", intro: "注销会永久删除账号、学习资料、图片、对话、学习记忆和平台授权，并失去剩余套餐与额度，无法恢复。仅保留不含个人信息的交易流水用于对账。",
  exportNote: "请先导出需要保留的资料，并确认备份文件已保存。其他设备上的离线副本需在对应设备清理。",
  export: "前往导出与备份", next: "我已了解，继续注销", cancel: "取消",
  confirm: "最后确认", confirmNote: "确认后将停止账号的学习服务并开始清理。若中途失败，请重试完成注销。",
  pending: "正在注销账号…", pendingNote: "正在清理资料，请保持页面打开。",
  failed: "注销尚未确认完成。部分内容可能已经清理，请重试；不要将此状态视为注销成功。",
  retry: "重试完成注销", done: "账号已注销", cleared: "此设备的离线资料已清理。",
  finish: "返回登录", admin: "管理员账号需先移交管理员权限，才能注销。",
};
const en: CopyShape<typeof zh> = {
  title: "Delete account", intro: "Deletion permanently removes your account, study data, images, conversations, learning memories and connected-platform authorizations. Your remaining plan and credits will be lost. This cannot be undone. Only transaction records without personal information are retained for accounting.",
  exportNote: "Export anything you want to keep and check that the backup file has saved. Offline copies on other devices must be cleared on those devices.",
  export: "Go to export and backup", next: "I understand, continue", cancel: "Cancel",
  confirm: "Final confirmation", confirmNote: "Confirming stops study services for this account and starts cleanup. If interrupted, retry to finish deleting the account.",
  pending: "Deleting your account…", pendingNote: "Cleaning up your data. Please keep this page open.",
  failed: "Deletion has not been confirmed. Some data may already be removed. Retry to finish; this does not mean your account was successfully deleted.",
  retry: "Retry account deletion", done: "Account deleted", cleared: "Offline data on this device has been cleared.",
  finish: "Return to sign in", admin: "Hand over admin rights before deleting this account.",
};
export const accountDeletionCopy = pickCopy("accountDeletion", { zh, en });
