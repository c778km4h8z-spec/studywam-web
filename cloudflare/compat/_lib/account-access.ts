import type { SupabaseClient } from "@supabase/supabase-js";

import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
/** Check on every server request, including requests with an already-issued JWT. */
export async function assertAccountActive(
  client: SupabaseClient,
  userId: string,
) {
  const { data, error } = await client
    .from("account_restrictions")
    .select("reason")
    .eq("user_id", userId)
    .eq("banned", true)
    .maybeSingle();
  if (error)
    throw Object.assign(new Error(accountServerCopy.accountUnknown), {
      statusCode: 503,
      reason: "account_status_unavailable",
    });
  if (data)
    throw Object.assign(
      new Error(
        accountServerCopy.bannedWithReason(String(data.reason)),
      ),
      { statusCode: 403, reason: "account_banned" },
    );
}
