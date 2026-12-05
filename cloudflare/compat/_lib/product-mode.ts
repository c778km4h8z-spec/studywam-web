import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../../shared/database.generated.ts";
import {
  PRODUCT_MODE_SETTING_KEY,
  type ProductMode,
  productModeFromSetting,
  productModeSettingValue,
} from "../../../shared/productMode.ts";

export type ProductModeClient = Pick<SupabaseClient<Database>, "from">;

export async function readProductMode(client: ProductModeClient): Promise<ProductMode> {
  const { data, error } = await client
    .from("app_settings")
    .select("setting_value")
    .eq("setting_key", PRODUCT_MODE_SETTING_KEY)
    .maybeSingle();

  if (error) throw error;
  return productModeFromSetting(data?.setting_value);
}

export async function writeProductMode(
  client: ProductModeClient,
  mode: ProductMode,
  updatedBy: string
): Promise<ProductMode> {
  const settingValue = productModeSettingValue(mode);
  const { error } = await client.from("app_settings").upsert(
    {
      setting_key: PRODUCT_MODE_SETTING_KEY,
      setting_value: settingValue as unknown as Json,
      updated_by: updatedBy,
    },
    { onConflict: "setting_key" }
  );

  if (error) throw error;
  return settingValue.mode;
}
