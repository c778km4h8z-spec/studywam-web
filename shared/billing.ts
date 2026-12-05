// Study WAM 的计费规则单一来源。
// 浏览器只使用它来显示方案；真正的额度扣减和模型权限仍由 Netlify + Supabase 强制执行。

export type AdvanceCreditTierKey = "new" | "returning";
export type ModelKey = "default";
export type ModelProvider = "deepseek";
export type FeatureKey =
  | "solve"
  | "batchCheck"
  | "wrongBook"
  | "flashcards"
  | "history"
  | "explain"
  | "report"
  | "cloudBackup"
  | "aiCardGeneration"
  | "aiPracticeGeneration"
  | "weakKnowledgeAnalysis"
  | "longTermReport"
  | "batchWrongBookAnalysis"
  | "reviewPlanGeneration"
  | "notebookStudy";
export type PlanKey = "free" | "plus" | "pro" | "max" | "lifetime";
export type TopupKey = "small" | "medium" | "large";
export type DateInput = string | number | Date;
export type StudyModeKey = "solve" | "explain" | "batch_check" | "chat";

// 服务器用这张表把请求模式绑定到套餐功能。不要在各个 Function 里分别猜测
// mode 是否需要哪项 feature；套餐定义仍然只有下面的 PLAN_CATALOG 一份。
// chat 与 solve 共用“做题/学习”功能；batch_check 是核心 AI 找错能力，
// 与 wrongBook（错题本持久化）分开。
export const STUDY_MODE_FEATURE_MAP: Readonly<Record<StudyModeKey, FeatureKey>> = Object.freeze({
  solve: "solve",
  explain: "explain",
  batch_check: "batchCheck",
  chat: "solve",
});

export function featureForStudyMode(value: unknown): FeatureKey | null {
  const mode = String(value || "").trim().toLowerCase() as StudyModeKey;
  return STUDY_MODE_FEATURE_MAP[mode] || null;
}

export interface AdvanceCreditTier {
  limit: number;
  fullPlanAccess?: boolean;
  allModels?: boolean;
  legacy?: boolean;
}

export interface ModelDefinition {
  key: ModelKey;
  label: string;
  provider: ModelProvider;
  apiModel?: string;
}

export type PlanFeatures = Record<FeatureKey, boolean>;

export interface PlanDefinition {
  key: PlanKey;
  label: string;
  priceCents: number;
  quotaLimit: number | null;
  allowedModels: readonly ModelKey[];
  features: PlanFeatures;
  cloudBackup: boolean;
  /** Whether the private wrong-book image copy may be stored in cloud storage. */
  wrongBookImageCloud: boolean;
  canUploadImages: boolean;
  maxImagesPerTurn: number;
  monthly: boolean;
  tagline?: string;
  lifetime?: boolean;
}

export interface TopupDefinition {
  key: TopupKey;
  label: string;
  priceCents: number;
  quotaAmount: number;
  tagline?: string;
}

export interface BillingRow {
  [key: string]: unknown;
  topup_balance?: unknown;
  topupBalance?: unknown;
  topup_granted?: unknown;
  topupGranted?: unknown;
  unlocked?: boolean | null;
  period_ends_at?: string | null;
  plan_key?: unknown;
  planKey?: unknown;
  quota_limit?: unknown;
  free_limit?: unknown;
  quota_used?: unknown;
  used_count?: unknown;
  model_usage?: unknown;
  modelUsage?: unknown;
}

export const DEFAULT_FREE_QUOTA = 20;
/** 2026-10-24 决定：Free 额度按任意连续 5 小时滑动窗口逐笔恢复。 */
export const FREE_SLIDING_WINDOW_HOURS = 5;
export const MAX_FREE_IMAGES_PER_TURN = 3;
export const MAX_PAID_IMAGES_PER_TURN = 4;

// 付款流程改造：只有第一次订阅购买会拿到预支额度。预支期间直接沿用目标套餐的
// 完整功能权限；管理员确认后转成正式
// 套餐，拒绝或取消则收回未使用部分。
//
// returning 仅为读取 v2 历史订单保留，新代码不会再发放这一档。保留它可以让旧的
// 待审核订单仍然能显示/回收，不会因为升级代码而留下无法处理的临时权限。
export const ADVANCE_CREDIT_TIERS: Record<AdvanceCreditTierKey, AdvanceCreditTier> = {
  new: { limit: 10, fullPlanAccess: true },
  returning: { limit: 30, allModels: true, legacy: true },
};

export const MODEL_KEYS = ["default"] as const satisfies readonly ModelKey[];

export const MODEL_CATALOG: Record<ModelKey, ModelDefinition> = {
  default: {
    key: "default",
    label: "统一 AI",
    provider: "deepseek",
  },
};

const ALL_FEATURES: PlanFeatures = {
  solve: true,
  batchCheck: true,
  wrongBook: true,
  flashcards: true,
  history: true,
  explain: true,
  report: true,
  cloudBackup: true,
  aiCardGeneration: true,
  aiPracticeGeneration: true,
  weakKnowledgeAnalysis: true,
  longTermReport: true,
  batchWrongBookAnalysis: true,
  reviewPlanGeneration: true,
  notebookStudy: true,
};

/** Plans on sale (2026-10-17): Free plus one paid plan, key "max" (shown as "Pro" since 2026-10-23). The legacy keys
 * "plus" and "pro" (shown as Legacy Plus / Legacy Pro; 旧版 Plus / 旧版 Pro in Chinese UI) are no longer sold; their holders keep them until the period ends,
 * can still upgrade to key "max", and orders already created for them are still fulfilled. */
export const SELLABLE_PLAN_KEYS: readonly PlanKey[] = ["max"];
export function planOnSale(planKey: unknown): boolean {
  return SELLABLE_PLAN_KEYS.includes(String(planKey) as PlanKey);
}

export const PLAN_CATALOG: Record<PlanKey, PlanDefinition> = {
  free: {
    key: "free",
    label: "免费",
    priceCents: 0,
    quotaLimit: DEFAULT_FREE_QUOTA,
    allowedModels: ["default"],
    features: {
      solve: true,
      batchCheck: true,
      wrongBook: false,
      flashcards: false,
      history: true,
      explain: false,
      report: false,
      // Text cloud sync is free (2026-10-17 decision); pictures stay on the device (wrongBookImageCloud, conversation images: Pro and up).
      cloudBackup: true,
      aiCardGeneration: false,
      aiPracticeGeneration: false,
      weakKnowledgeAnalysis: false,
      longTermReport: false,
      batchWrongBookAnalysis: false,
      reviewPlanGeneration: false,
      notebookStudy: false,
    },
    cloudBackup: true,
    wrongBookImageCloud: false,
    canUploadImages: true,
    maxImagesPerTurn: MAX_FREE_IMAGES_PER_TURN,
    monthly: true,
    tagline: "体验 StudyWAM",
  },
  plus: {
    key: "plus",
    label: "Legacy Plus",
    priceCents: 990,
    quotaLimit: 200,
    allowedModels: ["default"],
    features: {
      ...ALL_FEATURES,
      aiCardGeneration: false,
      aiPracticeGeneration: false,
      weakKnowledgeAnalysis: false,
      longTermReport: false,
      batchWrongBookAnalysis: false,
      reviewPlanGeneration: false,
      notebookStudy: false,
    },
    cloudBackup: true,
    wrongBookImageCloud: false,
    canUploadImages: true,
    maxImagesPerTurn: MAX_PAID_IMAGES_PER_TURN,
    monthly: true,
    tagline: "AI 陪你学",
  },
  pro: {
    key: "pro",
    label: "Legacy Pro",
    priceCents: 1990,
    quotaLimit: 400,
    allowedModels: ["default"],
    features: {
      ...ALL_FEATURES,
      weakKnowledgeAnalysis: false,
      longTermReport: false,
      batchWrongBookAnalysis: false,
      reviewPlanGeneration: false,
      notebookStudy: false,
    },
    cloudBackup: true,
    wrongBookImageCloud: true,
    canUploadImages: true,
    maxImagesPerTurn: MAX_PAID_IMAGES_PER_TURN,
    monthly: true,
    tagline: "AI 帮你整理和生成",
  },
  max: {
    key: "max",
    label: "Pro",
    priceCents: 4990,
    quotaLimit: 3000,
    allowedModels: ["default"],
    features: ALL_FEATURES,
    cloudBackup: true,
    wrongBookImageCloud: true,
    canUploadImages: true,
    maxImagesPerTurn: MAX_PAID_IMAGES_PER_TURN,
    monthly: true,
    tagline: "AI 理解你的学习状态",
  },
  lifetime: {
    key: "lifetime",
    label: "永久权益",
    priceCents: 0,
    quotaLimit: null,
    allowedModels: ["default"],
    features: ALL_FEATURES,
    cloudBackup: true,
    wrongBookImageCloud: true,
    canUploadImages: true,
    maxImagesPerTurn: MAX_PAID_IMAGES_PER_TURN,
    monthly: false,
    lifetime: true,
  },
};

// 补充包：一次性购买、永久有效的加权额度，月度额度用完后自动从这里扣。
// 单价刻意比所有订阅档位都贵，避免订阅用户改成一直买补充包而不订阅。
export const TOPUP_CATALOG: Record<TopupKey, TopupDefinition> = {
  small: {
    key: "small",
    label: "小补充包",
    priceCents: 890,
    quotaAmount: 60,
  },
  medium: {
    key: "medium",
    label: "中补充包",
    priceCents: 2490,
    quotaAmount: 200,
    tagline: "最划算",
  },
  large: {
    key: "large",
    label: "大补充包",
    priceCents: 5490,
    quotaAmount: 500,
  },
};

export const TOPUP_KEYS = ["small", "medium", "large"] as const satisfies readonly TopupKey[];

export function normalizeTopupKey(value: unknown): TopupKey | null {
  const key = String(value || "").trim().toLowerCase();
  return Object.hasOwn(TOPUP_CATALOG, key) ? key as TopupKey : null;
}

export function topupForKey(value: unknown): TopupDefinition | null {
  const key = normalizeTopupKey(value);
  return key ? TOPUP_CATALOG[key] : null;
}

export function topupBalanceForRow(row: BillingRow = {}): number {
  const balance = Number(row.topup_balance ?? row.topupBalance ?? 0);
  return Number.isSafeInteger(balance) && balance >= 0 ? balance : 0;
}

export function topupGrantedForRow(row: BillingRow = {}): number {
  const granted = Number(row.topup_granted ?? row.topupGranted ?? row.topup_balance ?? row.topupBalance ?? 0);
  return Number.isSafeInteger(granted) && granted >= 0 ? granted : 0;
}

export function normalizePlanKey(value: unknown): PlanKey {
  const key = String(value || "").trim().toLowerCase();
  return Object.hasOwn(PLAN_CATALOG, key) ? key as PlanKey : "free";
}

export function normalizeModelKey(value: unknown): ModelKey {
  const key = String(value || "default").trim().toLowerCase();
  return Object.hasOwn(MODEL_CATALOG, key) ? key as ModelKey : "default";
}

export function planForKey(value: unknown): PlanDefinition {
  return PLAN_CATALOG[normalizePlanKey(value)];
}

export function maxImagesPerTurnForPlan(planKey: unknown): number {
  return planForKey(planKey).maxImagesPerTurn || 0;
}

export function effectivePlanKey(row: BillingRow = {}): PlanKey {
  if (row.unlocked) return "lifetime";
  return normalizePlanKey(row.plan_key || row.planKey || "free");
}

export function isExpiredPeriod(row: BillingRow = {}, now: Date = new Date()): boolean {
  if (row.unlocked || !row.period_ends_at) return false;
  const end = new Date(row.period_ends_at).getTime();
  return Number.isFinite(end) && end <= now.getTime();
}

export function effectivePlanKeyAt(row: BillingRow = {}, now: Date = new Date()): PlanKey {
  return isExpiredPeriod(row, now) ? "free" : effectivePlanKey(row);
}

export function featuresForPlan(planKey: unknown): PlanFeatures {
  return { ...planForKey(planKey).features };
}

export function allowedModelsForPlan(planKey: unknown): ModelKey[] {
  return [...planForKey(planKey).allowedModels];
}

export function modelAllowedForPlan(planKey: unknown, modelKey: unknown): boolean {
  return planForKey(planKey).allowedModels.includes(normalizeModelKey(modelKey));
}

export function quotaLimitForPlan(planKey: unknown, row: BillingRow = {}): number | null {
  const catalogLimit = planForKey(planKey).quotaLimit;
  if (catalogLimit === null) return null;
  // 只要 row 里存了合法的 quota_limit 就使用它。预支期间 quota_limit 是“免费基线
  // + 10”，而 plan_key 由服务端权益接口临时按订单目标方案解释。
  const storedLimit = Number(row.quota_limit ?? row.free_limit);
  return Number.isSafeInteger(storedLimit) && storedLimit >= 0 ? storedLimit : catalogLimit;
}

export function quotaUsedForRow(row: BillingRow = {}): number {
  const used = Number(row.quota_used ?? row.used_count ?? 0);
  return Number.isSafeInteger(used) && used >= 0 ? used : 0;
}

export function modelUsageForRow(row: BillingRow = {}): Record<string, unknown> {
  const usage = row.model_usage ?? row.modelUsage ?? {};
  return usage && typeof usage === "object" && !Array.isArray(usage)
    ? { ...(usage as Record<string, unknown>) }
    : {};
}

export function upgradeAmountCents(fromPlanKey: unknown, toPlanKey: unknown): number {
  const from = planForKey(fromPlanKey);
  const to = planForKey(toPlanKey);
  if (!from || !to || to.priceCents <= from.priceCents) return 0;
  return to.priceCents - from.priceCents;
}

export const SUBSCRIPTION_PERIOD_DAYS = 30;

// 订阅周期固定计算 30×24 小时，不使用自然月；否则 8 月 31 日、9 月 1 日
// 等相邻日期会因为月份长度不同出现不可预测的到期日。
export function addSubscriptionPeriod(date: DateInput): Date {
  const result = new Date(date as string | number);
  result.setTime(result.getTime() + SUBSCRIPTION_PERIOD_DAYS * 24 * 60 * 60 * 1000);
  return result;
}

export interface SubscriptionGrantPeriodInput {
  paymentKind: unknown;
  activatedAt: DateInput;
  orderCreatedAt?: DateInput | null;
  currentPeriodActive: boolean;
  currentPeriodStartedAt?: DateInput | null;
  currentPeriodEndsAt?: DateInput | null;
}

// 2026-10-17 用户决定：付费 30 天从权益生效（审核通过 / 到账开通）起算，审核等待的天数不算在用户头上。
// 升级补的差价买的是下单时原套餐剩下的天数，这段天数同样从开通起算；原套餐在审核前到期也照样给足。
// 新订单遇到仍在周期内的套餐（赠送排队等）保持原周期不变。
export function grantedSubscriptionPeriod(input: SubscriptionGrantPeriodInput): { startedAt: string; endsAt: string } {
  const activated = new Date(input.activatedAt as string | number);
  const activatedIso = activated.toISOString();
  const currentStarted = input.currentPeriodStartedAt ? new Date(input.currentPeriodStartedAt as string | number) : null;
  const currentEnds = input.currentPeriodEndsAt ? new Date(input.currentPeriodEndsAt as string | number) : null;
  const ordered = input.orderCreatedAt ? new Date(input.orderCreatedAt as string | number) : null;
  const startedAt = input.currentPeriodActive && currentStarted && !Number.isNaN(currentStarted.getTime())
    ? currentStarted.toISOString()
    : activatedIso;
  if (input.paymentKind === "upgrade" && currentEnds && ordered
    && !Number.isNaN(currentEnds.getTime()) && !Number.isNaN(ordered.getTime())
    && currentEnds.getTime() > ordered.getTime()) {
    const remainingMs = currentEnds.getTime() - Math.min(ordered.getTime(), activated.getTime());
    return { startedAt, endsAt: new Date(activated.getTime() + remainingMs).toISOString() };
  }
  if (input.currentPeriodActive && currentEnds && !Number.isNaN(currentEnds.getTime())) {
    return { startedAt, endsAt: currentEnds.toISOString() };
  }
  return { startedAt: activatedIso, endsAt: addSubscriptionPeriod(activated).toISOString() };
}
