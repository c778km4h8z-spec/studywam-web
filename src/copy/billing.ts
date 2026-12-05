import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 套餐、补充包的显示名。2026-10-23 起在售付费档 key "max" 显示为 Pro；停售的 key "plus"/"pro" 显示为旧版 Plus / 旧版 Pro，避免与新 Pro 混淆。shared/billing.ts 里的中文名留给服务端与管理员页面；界面一律按 key 从这里取。 */
const zh = {
  plans: { free: "免费", plus: "旧版 Plus", pro: "旧版 Pro", max: "Pro", lifetime: "永久权益" } as Record<string, string>,
  taglines: { free: "体验 StudyWAM", plus: "AI 陪你学", pro: "AI 帮你整理和生成", max: "AI 老师、队友和全部学习工具" } as Record<string, string>,
  topups: { small: "小补充包", medium: "中补充包", large: "大补充包" } as Record<string, string>,
  topupTaglines: { medium: "最划算" } as Record<string, string>,
  unlimited: "不限",
} as const;

const en: CopyShape<typeof zh> = {
  plans: { free: "Free", plus: "Legacy Plus", pro: "Legacy Pro", max: "Pro", lifetime: "Lifetime" },
  taglines: { free: "Try StudyWAM", plus: "AI that studies with you", pro: "AI that organizes and creates for you", max: "Your AI teacher, teammates and every study tool" },
  topups: { small: "Small top-up", medium: "Medium top-up", large: "Large top-up" },
  topupTaglines: { medium: "Best value" },
  unlimited: "Unlimited",
};

export const billingCopy = pickCopy("billing", { zh, en });
