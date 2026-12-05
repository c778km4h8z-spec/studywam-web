import type { SupabaseClient } from "@supabase/supabase-js";
import { checked, reject } from "./feature-http.ts";
import { removeAllWrongBookImages } from "./wrong-book-image-storage.ts";
import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
export async function accountRestriction(
  client: SupabaseClient,
  userId: string,
) {
  let row = checked<any>(
    await client
      .from("account_restrictions")
      .select("banned,reason,banned_at,delete_after,purged_at")
      .eq("user_id", userId)
      .maybeSingle(),
  );
  if (
    row?.banned &&
    row.delete_after &&
    Date.parse(row.delete_after) <= Date.now() &&
    (!row.purged_at || row.purged_at < row.banned_at)
  ) {
    await removeAllWrongBookImages(client, userId);
    checked(await client.rpc("purge_banned_learning_data", { p_user: userId }));
    row = checked<any>(
      await client
        .from("account_restrictions")
        .select("banned,reason,banned_at,delete_after,purged_at")
        .eq("user_id", userId)
        .maybeSingle(),
    );
  }
  return row;
}
export async function deleteOwnedAccount(
  client: SupabaseClient,
  userId: string,
) {
  const admin = checked(
    await client
      .from("admin_users")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle(),
  );
  if (admin)
    reject(
      403,
      "admin_protected",
      accountServerCopy.adminCannotDelete,
    );
  // Storage files must be removed via Storage API before Auth deletion. SQL alone would orphan files.
  const bucket = client.storage.from("payment-proofs");
  for (let batch = 0; batch < 50; batch++) {
    const files = checked(await bucket.list(userId, { limit: 100, offset: 0 }));
    if (!files?.length) break;
    checked(await bucket.remove(files.map((f) => `${userId}/${f.name}`)));
    if (batch === 49)
      reject(
        503,
        "deletion_incomplete",
        accountServerCopy.deleteContinue,
      );
  }
  await removeAllWrongBookImages(client, userId);
  const { error } = await client.auth.admin.deleteUser(userId, false);
  if (error)
    reject(
      503,
      "deletion_incomplete",
      accountServerCopy.deleteIncomplete,
    );
}
