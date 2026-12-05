import type { SupabaseClient } from "@supabase/supabase-js";
import { checked, reject } from "../feature-http.ts";
import type { CloudflareR2BucketBinding } from "../types.ts";
import { deleteR2Objects, isObjectNotFoundError } from "./r2.ts";

export const WRONG_BOOK_IMAGE_BUCKET = "wrong-book-images";
export const MAX_WRONG_BOOK_CLOUD_IMAGE_BYTES = 900 * 1024;
const STORAGE_LIST_PAGE_SIZE = 1000;

export function wrongBookImagePath(userId: string, entryId: string, imageId: string) {
  return `${userId}/${entryId}--${imageId}.jpg`;
}

async function attemptDelete(task: () => Promise<void>): Promise<unknown | null> {
  try {
    await task();
    return null;
  } catch (error) {
    return isObjectNotFoundError(error) ? null : error;
  }
}

async function deleteFromBothProviders(
  client: SupabaseClient,
  paths: string[],
  r2?: CloudflareR2BucketBinding,
) {
  if (!paths.length) return;
  const errors = await Promise.all([
    attemptDelete(() => deleteR2Objects(r2, paths)),
    attemptDelete(async () => {
      const { error } = await client.storage.from(WRONG_BOOK_IMAGE_BUCKET).remove(paths);
      if (error) throw error;
    }),
  ]);
  const failure = errors.find(Boolean);
  if (failure) throw failure;
}

async function listLegacyWrongBookImagePaths(
  client: SupabaseClient,
  userId: string,
  entryId?: string,
) {
  const paths: string[] = [];
  const bucket = client.storage.from(WRONG_BOOK_IMAGE_BUCKET);
  const entryPrefix = entryId ? `${entryId}--` : null;
  for (let offset = 0; ; offset += STORAGE_LIST_PAGE_SIZE) {
    const { data, error } = await bucket.list(userId, {
      limit: STORAGE_LIST_PAGE_SIZE,
      offset,
      sortBy: { column: "name", order: "asc" },
    });
    if (error) throw error;
    const rows = data || [];
    for (const row of rows) {
      const name = typeof row?.name === "string" ? row.name : "";
      if (!name || name.includes("/") || !name.endsWith(".jpg")) continue;
      if (entryPrefix && !name.startsWith(entryPrefix)) continue;
      paths.push(`${userId}/${name}`);
    }
    if (rows.length < STORAGE_LIST_PAGE_SIZE) break;
  }
  return paths;
}

export async function removeWrongBookEntryImages(
  client: SupabaseClient,
  userId: string,
  entryId: string,
  r2?: CloudflareR2BucketBinding,
) {
  const rows = checked<any[] | null>(await client.from("wrong_book_image_objects")
    .select("object_path").eq("user_id", userId).eq("entry_id", entryId));
  const indexedPaths = (rows || []).map((row) => row.object_path).filter(Boolean);
  const legacyPaths = await listLegacyWrongBookImagePaths(client, userId, entryId);
  const paths = [...new Set([...indexedPaths, ...legacyPaths])];
  await deleteFromBothProviders(client, paths, r2);
  checked(await client.rpc("delete_wrong_book_image_entry", {
    p_user_id: userId,
    p_entry_id: entryId,
  }));
  return paths.length;
}

export async function removeAllWrongBookImages(
  client: SupabaseClient,
  userId: string,
  r2?: CloudflareR2BucketBinding,
) {
  for (let offset = 0; ; offset += 500) {
    const rows = checked<any[] | null>(await client.from("wrong_book_image_objects")
      .select("object_path").eq("user_id", userId).range(offset, offset + 499));
    if (!rows?.length) break;
    const paths = rows.map((row) => row.object_path).filter(Boolean);
    await deleteFromBothProviders(client, paths, r2);
    if (rows.length < 500) break;
  }
  const legacyPaths = await listLegacyWrongBookImagePaths(client, userId);
  await deleteFromBothProviders(client, legacyPaths, r2);
  checked(await client.rpc("clear_wrong_book_image_usage", { p_user_id: userId }));
}
