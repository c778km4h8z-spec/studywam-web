import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  title: "免费 Pro 活动展示", enabled: "已显示：符合条件的用户可以看到弹窗和领取入口。",
  disabled: "已隐藏：不显示弹窗和领取入口，已领取的权益不受影响。",
  label: "显示免费 Pro 活动", loading: "正在读取活动设置…", saving: "正在保存…",
  failed: "活动设置未确认，请重试。", retry: "重新读取",
};
const en: CopyShape<typeof zh> = {
  title: "Free Pro campaign visibility", enabled: "Visible: eligible users see the invitation and claim entry.",
  disabled: "Hidden: no invitation or claim entry. Already claimed benefits stay active.",
  label: "Show the free Pro campaign", loading: "Loading campaign settings…", saving: "Saving…",
  failed: "Couldn't confirm the campaign setting. Please try again.", retry: "Reload",
};
export const maxGiftAdminCopy = pickCopy("maxGiftAdmin", { zh, en });
