import { getSupabaseAdminClient } from "./_lib/supabase.js";
import { checked } from "./_lib/feature-http.ts";
import { removeAllWrongBookImages } from "./_lib/wrong-book-image-storage.ts";
import { purgeAnnotationLearningMarks } from "../api/annotationLearning/store.ts";
const WRONG_BOOK_IMAGE_RETENTION_DAYS = 90;

export async function runAccountRetention({
  client = getSupabaseAdminClient(),
  removeImages = removeAllWrongBookImages,
  now = () => new Date(),
  purgeExtraData,
}: {
  client?: any;
  removeImages?: (client: any, userId: string, expectedBanAt?: string) => Promise<unknown>;
  now?: () => Date;
  /** Data outside Supabase (learning memories in D1) removed for a due banned account before the SQL purge. */
  purgeExtraData?: (client: any, userId: string, expectedBanAt?: string) => Promise<unknown>;
} = {}) {
  const rows = checked<any[]>(
    await client
      .from("account_restrictions")
      .select("user_id,banned_at,purged_at")
      .eq("banned", true)
      .eq("retention_pending", true)
      .lte("delete_after", now().toISOString())
      .order("delete_after")
      .limit(20),
  );
  for (const row of rows) {
    if (!row.purged_at || row.purged_at < row.banned_at) {
      // 单个账号清理失败不能拖垮整轮：跳过它，下一次定时任务再试。
      try {
        await removeImages(client, row.user_id, row.banned_at);
      } catch {
        continue;
      }
      if (purgeExtraData) {
        // Before the SQL purge: it stamps purged_at, after which this account would never be retried.
        try {
          await purgeExtraData(client, row.user_id, row.banned_at);
        } catch {
          continue;
        }
      }
      try {
        // This table was added after the SQL purge's fixed table list. Clear it
        // before the RPC stamps purged_at so a failed delete can be retried.
        await purgeAnnotationLearningMarks(client, row.user_id);
      } catch {
        continue;
      }
      checked(
        await client.rpc("purge_banned_learning_data", { p_user: row.user_id }),
      );
    }
  }

  // 退订后云端错题图片保留 90 天。订阅到期不会自动改写 period_ends_at，
  // 所以它就是这一轮订阅的失效时刻；续订会把它推到将来，自然退出这个集合。
  const cutoff = new Date(now().getTime() - WRONG_BOOK_IMAGE_RETENTION_DAYS * 86_400_000);
  const lapsed = checked<any[]>(
    await client.rpc("wrong_book_image_retention_due", {
      p_cutoff: cutoff.toISOString(),
      p_limit: 20,
    }),
  );
  for (const row of lapsed || []) {
    try {
      await removeImages(client, row.user_id);
    } catch {
      // 不打标记，下一轮重试；宁可多试几次也不要留下删不掉的残留。
      continue;
    }
    checked(
      await client.rpc("mark_wrong_book_images_purged", { p_user: row.user_id }),
    );
  }

  // 学习记忆墓碑满 30 天后清空内容、只留指纹（supabase_learning_memory.sql）。
  // 迁移尚未执行时函数不存在：忽略这一步，不能拖垮上面的账号清理。
  try {
    await client.rpc("learning_memory_purge_tombstones");
  } catch {
    // 下一轮再试。
  }
  return { statusCode: 200 };
}
