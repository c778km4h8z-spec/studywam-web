import {
  getSupabaseAdminClient,
  requireAdminUser,
  requireAuthenticatedUser,
} from "./_lib/supabase.js";
import {
  checked,
  guarded,
  parseBody,
  reject,
  reply,
  validUuid,
} from "./_lib/feature-http.ts";
import {
  addSubscriptionPeriod,
  effectivePlanKeyAt,
  planForKey,
} from "../../shared/billing.ts";

import { accountServerCopy } from "../../shared/copy/serverAccount.ts";
/**
 * 管理员后台专用：把真实的数据库错误摘要带到界面上。
 * 这些页面只有管理员能看到，藏起错误码换来的只是排查时的瞎猜。
 */
function describeDbError(what: string, error: any) {
  const code = String(error?.code || "").trim();
  const message = String(error?.message || "").trim().slice(0, 200);
  return `${what}${code ? `（${code}）` : ""}${message ? `：${message}` : ""}`;
}

const GRANTABLE_PLANS = ["plus", "pro", "max"];
// 档位高低用来区分升级 / 同档续期 / 降级，三种要走不同的写法。
const PLAN_RANK: Record<string, number> = { free: 0, plus: 1, pro: 2, max: 3 };
const MAX_GRANT_CREDITS = 100000;
const ENTITLEMENT_COLUMNS =
  "plan_key,unlocked,quota_limit,quota_used,topup_balance,period_started_at,period_ends_at";

export function createCommunityHandler({
  getClient = getSupabaseAdminClient,
  requireIdentity = requireAuthenticatedUser,
  requireAdmin = requireAdminUser,
  now = () => new Date(),
} = {}) {
  return guarded(async (event) => {
    const body = parseBody(event),
      client = getClient();
    if (body.action === "submit" || body.action === "mine") {
      // Feedback is for active users; banned users use the work-email appeal link.
      const user = await requireIdentity(event, client);
      if (body.action === "mine")
        return reply(200, {
          items: checked(
            await client
              .from("user_feedback")
              .select("id,category,message,status,created_at")
              .eq("user_id", user.id)
              .order("created_at", { ascending: false })
              .limit(20),
          ),
        });
      if (
        !validUuid(body.id) ||
        !["bug", "suggestion", "appeal", "other"].includes(body.category) ||
        typeof body.message !== "string" ||
        body.message.trim().length < 5 ||
        body.message.trim().length > 2000
      )
        reject(
          400,
          "invalid_feedback",
          accountServerCopy.feedbackInvalid,
        );
      checked(
        await client.rpc("submit_user_feedback", {
          p_id: body.id,
          p_user: user.id,
          p_category: body.category,
          p_message: body.message.trim(),
        }),
      );
      return reply(200, { ok: true });
    }
    const admin = await requireAdmin(event, client);
    if (body.action === "inbox") {
      const page =
        Number.isInteger(body.page) && body.page >= 0 && body.page <= 10000
          ? body.page
          : 0;
      // 这是打开「我的」时自动发的第一个请求。以前它一失败就抛出通用的
      // “服务暂不可用”，整个管理员面板看起来就像坏了，却看不出坏在哪一步。
      // 管理员界面只给自己看，这里把真实的数据库错误码带回去。
      const inbox = await client.rpc("admin_feedback_inbox", {
        p_admin: admin.id,
        p_status:
          body.status === "open" || body.status === "resolved"
            ? body.status
            : null,
        p_offset: page * 20,
        p_limit: 20,
      });
      if (inbox.error) {
        console.error("inbox_failed", inbox.error);
        return reply(200, {
          items: [],
          warnings: [describeDbError(accountServerCopy.inboxFailed, inbox.error)],
        });
      }
      return reply(200, { items: inbox.data || [] });
    }
    if (body.action === "resolve") {
      if (!validUuid(body.id) || !["open", "resolved"].includes(body.status))
        reject(400, "invalid_request", accountServerCopy.feedbackStatusInvalid);
      checked(
        await client
          .from("user_feedback")
          .update({ status: body.status, handled_by: admin.id })
          .eq("id", body.id),
      );
      return reply(200, { ok: true });
    }
    if (body.action === "lookup") {
      const query = typeof body.query === "string" ? body.query.trim() : "";
      if (!query || query.length > 254)
        reject(400, "invalid_query", accountServerCopy.enterEmailOrId);
      const accounts =
        checked<any[]>(
          await client.rpc("lookup_moderation_account", { p_query: query }),
        ) || [];
      // 发放之前先看清这个账号现在有什么：避免重复发、发错档，或者对一个
      // 正在计费周期里的用户误判额度。
      const target = accounts[0];
      // 权益和发放记录只是“发放前的参考”，不是查账号这件事本身。任何一个出问题
      // 都不该把整次查找变成 503——那样连封禁/解封都跟着用不了。失败就带一条
      // 明确的说明回去，让管理员知道缺的是哪一块，而不是只看到“服务暂不可用”。
      const warnings: string[] = [];
      let entitlement: unknown = null;
      let grants: unknown[] = [];
      if (target) {
        const usage = await client
          .from("usage_entitlements")
          .select(ENTITLEMENT_COLUMNS)
          .eq("user_id", target.user_id)
          .maybeSingle();
        if (usage.error) {
          console.error("lookup_entitlement_failed", usage.error);
          warnings.push(describeDbError(accountServerCopy.entitlementReadFailed, usage.error));
        } else entitlement = usage.data;

        const history = await client
          .from("admin_grants")
          .select("kind,amount,plan_key,note,status,created_at")
          .eq("user_id", target.user_id)
          .order("created_at", { ascending: false })
          .limit(10);
        if (history.error) {
          console.error("lookup_grants_failed", history.error);
          warnings.push(
            history.error.code === "42P01"
              ? accountServerCopy.grantsTableMissing
              : describeDbError(accountServerCopy.grantsReadFailed, history.error),
          );
        } else grants = history.data || [];
      }
      return reply(200, { accounts, entitlement, grants, warnings });
    }
    if (body.action === "grantCredits" || body.action === "grantPlan") {
      const credits = body.action === "grantCredits";
      if (!validUuid(body.grantId))
        reject(400, "grant_id_required", accountServerCopy.grantIdMissing);
      if (!validUuid(body.userId))
        reject(400, "invalid_grant", accountServerCopy.accountIdInvalid);
      if (
        credits &&
        (!Number.isInteger(body.amount) ||
          body.amount < 1 ||
          body.amount > MAX_GRANT_CREDITS)
      )
        reject(
          400,
          "invalid_grant",
          accountServerCopy.grantRange(MAX_GRANT_CREDITS),
        );
      if (!credits && !GRANTABLE_PLANS.includes(body.planKey))
        reject(400, "invalid_grant", accountServerCopy.choosePlan);
      const note =
        typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";

      // 发套餐之前先看清目标账号现在是什么状态，并在留痕之前把该拒绝的拒绝掉，
      // 免得留下一条“其实没发生”的记录。
      const before = credits
        ? null
        : checked<any>(
            await client
              .from("usage_entitlements")
              .select(ENTITLEMENT_COLUMNS)
              .eq("user_id", body.userId)
              .maybeSingle(),
          );
      let mode = "upgrade";
      if (!credits) {
        // 永久权益是不可逆的：发任何月度套餐都会把 unlocked 置回 false，
        // 等于一次误点就收回了这个账号的永久权益。这里直接不允许。
        if (before?.unlocked)
          reject(
            409,
            "lifetime_protected",
            accountServerCopy.lifetimeGrant,
          );
        const currentKey = effectivePlanKeyAt(before || {}, now());
        const currentRank = PLAN_RANK[currentKey] ?? 0;
        const targetRank = PLAN_RANK[body.planKey] ?? 0;
        mode =
          currentRank === targetRank && currentRank > 0
            ? "renew"
            : targetRank < currentRank
              ? "downgrade"
              : "upgrade";
        // 降级会把额度上限压低到已用量之下，而对方多半是付过更高档的钱的。
        // 必须由管理员再确认一次，不能靠下拉框选错就直接生效。
        if (mode === "downgrade" && body.allowDowngrade !== true)
          reject(
            409,
            "downgrade_requires_confirm",
            accountServerCopy.downgradeConfirm(currentKey.toUpperCase(), String(body.planKey).toUpperCase()),
          );
      }

      const at = now().toISOString();
      const target = credits ? null : planForKey(body.planKey);
      const currentPeriodActive = !credits
        && before?.period_ends_at
        && new Date(before.period_ends_at).getTime() > new Date(at).getTime();
      const periodStartedAt = credits
        ? null
        : mode === "renew"
          ? at
          : currentPeriodActive
            ? before?.period_started_at || at
            : at;
      const periodBase = mode === "renew" && before?.period_ends_at
        ? new Date(before.period_ends_at)
        : new Date(at);
      const periodEndsAt = credits
        ? null
        : mode !== "renew" && currentPeriodActive
          ? before?.period_ends_at
          : addSubscriptionPeriod(periodBase).toISOString();

      // admin_grants.id、grant ledger 和权益 mutation 在同一个数据库事务里。
      // HTTP 响应丢失后用同一个 grantId 重试，只会读取已完成结果。
      const grantResponse = await client.rpc("apply_admin_entitlement_grant", {
        p_grant_id: body.grantId,
        p_admin_id: admin.id,
        p_user_id: body.userId,
        p_kind: credits ? "credits" : "plan",
        p_amount: credits ? body.amount : null,
        p_plan_key: credits ? null : body.planKey,
        p_note: note,
        p_grant_mode: credits ? "credits" : mode,
        p_quota_limit: target?.quotaLimit ?? null,
        p_period_started_at: periodStartedAt,
        p_period_ends_at: periodEndsAt,
      });
      if (
        grantResponse.error
        && /admin_grant_id_reused|admin_grant_ledger_conflict/i.test(
          String(grantResponse.error.message || ""),
        )
      ) {
        reject(
          409,
          "admin_grant_id_reused",
          accountServerCopy.grantIdReused,
        );
      }
      const grantResult = checked<any>(grantResponse);
      const entitlement = checked<any>(
        await client
          .from("usage_entitlements")
          .select(ENTITLEMENT_COLUMNS)
          .eq("user_id", body.userId)
          .maybeSingle(),
      );
      return reply(200, {
        ok: true,
        grantId: body.grantId,
        replayed: grantResult?.replayed === true,
        mode: grantResult?.mode || (credits ? "credits" : mode),
        topupBalance: grantResult?.topupBalance ?? entitlement?.topup_balance ?? 0,
        entitlement,
      });
    }
    if (body.action === "restrict") {
      if (
        !validUuid(body.userId) ||
        typeof body.banned !== "boolean" ||
        typeof body.reason !== "string" ||
        body.reason.trim().length < 3 ||
        body.reason.trim().length > 500
      )
        reject(400, "invalid_restriction", accountServerCopy.banReason);
      checked(
        await client.rpc("set_account_restriction", {
          p_admin: admin.id,
          p_user: body.userId,
          p_banned: body.banned,
          p_reason: body.reason.trim(),
        }),
      );
      return reply(200, { ok: true });
    }
    return reject(400, "unknown_action", accountServerCopy.actionInvalid);
  });
}
export const handler = createCommunityHandler();
