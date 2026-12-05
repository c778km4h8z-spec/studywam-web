import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** 订阅页的界面文案。 */
const zh = {
  plans: {
    free: { quota: "显示任意连续 5 小时滑动窗口内的剩余使用额度（百分比）；每笔用量满 5 小时后逐笔恢复", benefits: [{ tone: "positive", title: "苏格拉底式做题" }, { tone: "positive", title: "AI 对话 / 追问" }, { tone: "positive", title: "本地历史", detail: "文字和本地图片" }, { tone: "negative", title: "讲题检查" }, { tone: "negative", title: "书架和学习卡片" }, { tone: "positive", title: "文字云同步", detail: "图片留在本机" }, { tone: "positive", title: "学习记忆", detail: "100 条" }, { tone: "positive", title: "AI 老师和一位队友", detail: "单独聊" }, { tone: "negative", title: "队友群聊" }] },
    plus: { quota: "显示本周期剩余使用额度（百分比）", benefits: [{ tone: "positive", title: "苏格拉底式学习和讲题检查" }, { tone: "positive", title: "书架" }, { tone: "positive", title: "学习卡片", detail: "手动创建和整理" }, { tone: "positive", title: "本地历史", detail: "文字和本地图片" }, { tone: "positive", title: "文字云备份" }, { tone: "negative", title: "云端图片" }, { tone: "negative", title: "AI 自动生成卡片和练习" }] },
    pro: { quota: "显示本周期剩余使用额度（百分比）", benefits: [{ tone: "positive", title: "包含 Plus 全部能力" }, { tone: "positive", title: "AI 自动生成学习卡片" }, { tone: "positive", title: "AI 根据错题生成针对性练习" }, { tone: "positive", title: "书本图片云备份" }, { tone: "positive", title: "约 400 道常规题" }] },
    max: { quota: "显示本周期剩余使用额度（百分比）", benefits: [{ tone: "positive", title: "苏格拉底式做题和讲题检查" }, { tone: "positive", title: "多位队友和群聊", detail: "一起讨论，@ 谁谁回答" }, { tone: "positive", title: "学习记忆", detail: "不限条数" }, { tone: "positive", title: "联网搜索" }, { tone: "positive", title: "书架、错题和学习卡片", detail: "AI 生成卡片和针对性练习" }, { tone: "positive", title: "对话和错题图片云同步" }, { tone: "positive", title: "薄弱点分析、长期报告和复习方案" }, { tone: "positive", title: "约 3000 道常规题", detail: "长推理、长回答会用更多使用额度" }] },
  } as Record<string, { quota: string; benefits: ReadonlyArray<{ tone: "positive" | "negative"; title: string; detail?: string }> }>,
  title: "选择适合你的 StudyWAM",
  tabsLabel: "选择订阅方案",
  plansLabel: "订阅方案",
  current: "当前方案",
  perPeriod: "/ 30天",
  selectionTitle: (plan: string, price: string, paid: boolean) => `${plan} · ${price}${paid ? " / 30天" : ""}`,
  imageNote: (count: number) => `可上传图片 · 每轮最多 ${count} 张`,
  localDev: "本地开发模式已开放全部模型和功能，不会创建线上订单。",
  lifetime: "当前账号已经拥有永久权益，无需再次订阅。",
  free: "Free 无需购买；使用额度按任意连续 5 小时滑动窗口计算，每笔用量在使用满 5 小时后逐笔恢复，不会统一重置。历史和账号仍可访问。",
  samePlan: (plan: string) => `你正在使用 ${plan}，可以选择更高档方案升级。`,
  samePlanTop: (plan: string) => `你正在使用 ${plan}。`,
  legacyPlan: (plan: string) => `${plan} 已停止购买：当前周期到期前照常使用，也可以补差价升级到 Pro。`,
  noDowngrade: "当前方案已经更高，暂不支持降级；可以在本周期结束后再选择新的方案。",
  noPaymentOption: "暂时无法生成这个方案的付款选项，请联系管理员确认价格和收款码。",
  topupsTitle: "额外使用额度",
  topupsLead: "订阅的使用额度用完后才开始用，永久有效。",
  topupsLabel: "额外使用额度",
  topupLine: (tagline: string) => `${tagline ? `${tagline} · ` : ""}额外使用额度 · 永久有效`,
  footnote: "付款由管理员人工核对到账后生效；补差价升级会保留当前的 30 天周期。",
} as const;

const en: CopyShape<typeof zh> = {
  plans: {
    free: { quota: "Shows remaining usage as a percentage within any rolling 5-hour window; each use returns 5 hours after it was made", benefits: [{ tone: "positive", title: "Socratic problem solving" }, { tone: "positive", title: "AI chat and follow-ups" }, { tone: "positive", title: "Local history", detail: "Text and images on this device" }, { tone: "negative", title: "Explain check" }, { tone: "negative", title: "Shelf and study cards" }, { tone: "positive", title: "Text cloud sync", detail: "Images stay on this device" }, { tone: "positive", title: "Learning memory", detail: "100 items" }, { tone: "positive", title: "AI teacher and one teammate", detail: "One-to-one chats" }, { tone: "negative", title: "Teammate group chats" }] },
    plus: { quota: "Shows usage left this period as a percentage", benefits: [{ tone: "positive", title: "Socratic learning and explain check" }, { tone: "positive", title: "Shelf" }, { tone: "positive", title: "Study cards", detail: "Create and organize by hand" }, { tone: "positive", title: "Local history", detail: "Text and images on this device" }, { tone: "positive", title: "Text cloud backup" }, { tone: "negative", title: "Cloud images" }, { tone: "negative", title: "AI-generated cards and practice" }] },
    pro: { quota: "Shows usage left this period as a percentage", benefits: [{ tone: "positive", title: "Everything in Plus" }, { tone: "positive", title: "AI-generated study cards" }, { tone: "positive", title: "Targeted practice from your mistakes" }, { tone: "positive", title: "Cloud backup for book images" }, { tone: "positive", title: "About 400 everyday questions" }] },
    max: { quota: "Shows usage left this period as a percentage", benefits: [{ tone: "positive", title: "Socratic solving and explanation checks" }, { tone: "positive", title: "More teammates and group chats", detail: "Discuss together; @ whoever should answer" }, { tone: "positive", title: "Learning memory", detail: "No limit" }, { tone: "positive", title: "Web search" }, { tone: "positive", title: "Shelf, mistakes and study cards", detail: "AI-made cards and targeted practice" }, { tone: "positive", title: "Cloud sync for conversation and mistake images" }, { tone: "positive", title: "Weak-topic analysis, long-term reports and review plans" }, { tone: "positive", title: "About 3000 everyday questions", detail: "Long reasoning and long answers use more" }] },
  },
  title: "Choose your StudyWAM",
  tabsLabel: "Choose a plan",
  plansLabel: "Plans",
  current: "Current plan",
  perPeriod: "/ 30 days",
  selectionTitle: (plan, price, paid) => `${plan} · ${price}${paid ? " / 30 days" : ""}`,
  imageNote: (count) => `Images allowed · up to ${count} per turn`,
  localDev: "Local development mode opens every model and feature and never creates a real order.",
  lifetime: "You already have lifetime access, so there's nothing to subscribe to.",
  free: "Free needs no purchase. Usage follows a rolling 5-hour window; each use returns 5 hours after it was made, so usage does not reset all at once. Your history and account stay available.",
  samePlan: (plan) => `You're on ${plan}. You can upgrade to a higher plan.`,
  samePlanTop: (plan) => `You're on ${plan}.`,
  legacyPlan: (plan) => `${plan} is no longer sold. It keeps working until this period ends, and you can upgrade to Pro for the difference.`,
  noDowngrade: "Your current plan is higher. Downgrading isn't supported yet; pick a new plan after this period ends.",
  noPaymentOption: "Payment for this plan isn't available right now. Please ask an admin to confirm the price and payment code.",
  topupsTitle: "Extra usage",
  topupsLead: "Kicks in once your plan's usage runs out. Never expires.",
  topupsLabel: "Extra AI usage",
  topupLine: (tagline) => `${tagline ? `${tagline} · ` : ""}Extra AI usage · never expires`,
  footnote: "Payments take effect once an admin confirms they arrived. Upgrading keeps your current 30-day period.",
};

export const subscriptionCopy = pickCopy("subscription", { zh, en });
