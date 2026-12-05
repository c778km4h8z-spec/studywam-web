import type { SupabaseClient } from "@supabase/supabase-js";
import { checked, reject } from "./feature-http.ts";

export const WRONG_BOOK_IMAGE_BUCKET = "wrong-book-images";
export const MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES = 900 * 1024;

export function wrongBookImagePath(userId: string, entryId: string, imageId: string) {
  return `${userId}/${entryId}--${imageId}.jpg`;
}

export async function removeWrongBookEntryImages(
  client: SupabaseClient,
  userId: string,
  entryId: string,
) {
  const rows = checked<any[] | null>(await client.from("wrong_book_image_objects")
    .select("object_path").eq("user_id", userId).eq("entry_id", entryId));
  const paths = (rows || []).map((row) => row.object_path).filter(Boolean);
  if (paths.length) checked(await client.storage.from(WRONG_BOOK_IMAGE_BUCKET).remove(paths));
  checked(await client.rpc("delete_wrong_book_image_entry", {
    p_user_id: userId,
    p_entry_id: entryId,
  }));
  return paths.length;
}

export async function removeAllWrongBookImages(
  client: SupabaseClient,
  userId: string,
) {
  const bucket = client.storage.from(WRONG_BOOK_IMAGE_BUCKET);
  for (let offset = 0; ; offset += 500) {
    const rows = checked<any[] | null>(await client.from("wrong_book_image_objects")
      .select("object_path").eq("user_id", userId).range(offset, offset + 499));
    if (!rows?.length) break;
    const paths = rows.map((row) => row.object_path).filter(Boolean);
    if (paths.length) checked(await bucket.remove(paths));
    if (rows.length < 500) break;
  }
  checked(await client.rpc("clear_wrong_book_image_usage", { p_user_id: userId }));
}
