import { PLAN_CATALOG, type FeatureKey } from "./billing.ts";

export type MaxInsightAction = "weak_knowledge" | "long_term_report" | "batch_wrong_book" | "review_plan";

export const MAX_INSIGHT_RULES: Readonly<Record<MaxInsightAction, {
  feature: FeatureKey;
  cost: number | ((count: number) => number);
}>> = Object.freeze({
  weak_knowledge: { feature: "weakKnowledgeAnalysis", cost: 4 },
  long_term_report: { feature: "longTermReport", cost: 8 },
  batch_wrong_book: {
    feature: "batchWrongBookAnalysis",
    cost: (count: number) => ({ 10: 6, 20: 9, 30: 12 }[count] || 0),
  },
  review_plan: { feature: "reviewPlanGeneration", cost: 4 },
});

export function maxInsightCost(action: MaxInsightAction, itemCount = 0): number {
  if (!Object.hasOwn(MAX_INSIGHT_RULES, action)) return 0;
  const rule = MAX_INSIGHT_RULES[action];
  return typeof rule.cost === "function" ? rule.cost(itemCount) : rule.cost;
}

export function maxInsightEstimatedPercent(action: MaxInsightAction, itemCount = 0): number {
  const quotaLimit = PLAN_CATALOG.max.quotaLimit;
  return quotaLimit ? maxInsightCost(action, itemCount) / quotaLimit * 100 : 0;
}
