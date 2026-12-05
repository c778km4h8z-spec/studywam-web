export const PRODUCT_MODE_SETTING_KEY = "product_mode" as const;

export const PRODUCT_MODES = {
  subscriptions: "subscriptions",
  allFree: "all_free",
} as const;

export type ProductMode = (typeof PRODUCT_MODES)[keyof typeof PRODUCT_MODES];

export interface ProductModeSettingValue {
  mode: ProductMode;
}

export interface PublicProductModeState {
  mode: ProductMode;
  allFree: boolean;
  subscriptionsVisible: boolean;
  label: string;
}

export const DEFAULT_PRODUCT_MODE: ProductMode = PRODUCT_MODES.subscriptions;

export function isProductMode(value: unknown): value is ProductMode {
  return Object.values(PRODUCT_MODES).includes(value as ProductMode);
}

export function normalizeProductMode(value: unknown): ProductMode {
  return isProductMode(value) ? value : DEFAULT_PRODUCT_MODE;
}

export function productModeFromSetting(value: unknown): ProductMode {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return DEFAULT_PRODUCT_MODE;
  }
  return normalizeProductMode((value as { mode?: unknown }).mode);
}

export function productModeSettingValue(mode: unknown): ProductModeSettingValue {
  return { mode: normalizeProductMode(mode) };
}

export function isAllFreeProductMode(mode: unknown): boolean {
  return normalizeProductMode(mode) === PRODUCT_MODES.allFree;
}

export function publicProductModeState(mode: unknown): PublicProductModeState {
  const normalized = normalizeProductMode(mode);
  const allFree = normalized === PRODUCT_MODES.allFree;
  return {
    mode: normalized,
    allFree,
    subscriptionsVisible: !allFree,
    label: allFree ? "内测期间全部免费" : "订阅套餐",
  };
}
