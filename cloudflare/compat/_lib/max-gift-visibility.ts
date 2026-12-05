import type { ProductModeClient } from "./product-mode.ts";

const SETTING_KEY = "max_gift_visibility";

export async function readMaxGiftVisibility(client: ProductModeClient): Promise<boolean> {
  const { data, error } = await client.from("app_settings").select("setting_value")
    .eq("setting_key", SETTING_KEY).maybeSingle();
  if (error) throw error;
  if (!data) return true; // Preserve the existing campaign until an admin hides it.
  const value = data.setting_value;
  return typeof value === "object" && value !== null && !Array.isArray(value) && value.visible === true;
}

export async function writeMaxGiftVisibility(client: ProductModeClient, visible: boolean, updatedBy: string): Promise<boolean> {
  const { error } = await client.from("app_settings").upsert({
    setting_key: SETTING_KEY, setting_value: { visible }, updated_by: updatedBy,
  }, { onConflict: "setting_key" });
  if (error) throw error;
  return visible;
}
