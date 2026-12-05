import { paperUiCopy } from "../copy/paperUi.ts";
import { useEffect, useRef, useState } from "react";
import { useFeatureAuth } from "./useFeatureAuth.ts";
import { featureRequest } from "./request.ts";
type Item = {
  id: string;
  user_id: string;
  email: string;
  category: string;
  message: string;
  status: string;
  created_at: string;
};
type Account = {
  user_id: string;
  email: string;
  banned: boolean;
  reason: string | null;
};
type Entitlement = {
  plan_key: string;
  unlocked: boolean;
  quota_limit: number | null;
  quota_used: number;
  topup_balance: number;
  period_ends_at: string | null;
};
type Grant = {
  kind: string;
  amount: number | null;
  plan_key: string | null;
  note: string;
  status: string;
  created_at: string;
};
const PLAN_LABELS: Record<string, string> = {
  free: "免费",
  plus: "旧版 Plus",
  pro: "旧版 Pro",
  max: "Pro",
  lifetime: "永久权益",
};
const PLAN_RANK: Record<string, number> = { free: 0, plus: 1, pro: 2, max: 3 };

/**
 * 发放前先判断这次是升级、同档续期还是降级，让确认文案在点下去之前就说清楚。
 * 服务端会用同一套规则再判一次，这里只负责让人看见。
 */
function planMode(entitlement: Entitlement | null, target: string) {
  if (!entitlement) return "upgrade";
  if (entitlement.unlocked) return "lifetime";
  const expired =
    entitlement.period_ends_at &&
    new Date(entitlement.period_ends_at).getTime() <= Date.now();
  const current = PLAN_RANK[expired ? "free" : entitlement.plan_key] ?? 0;
  const wanted = PLAN_RANK[target] ?? 0;
  if (current === wanted && current > 0) return "renew";
  return wanted < current ? "downgrade" : "upgrade";
}
export default function ModerationPanel() {
  const { accessToken, refreshSession } = useFeatureAuth(),
    options = { accessToken, getSession: refreshSession };
  const [items, setItems] = useState<Item[]>([]),
    [page, setPage] = useState(0),
    [filter, setFilter] = useState("open"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [query, setQuery] = useState(""),
    [account, setAccount] = useState<Account | null>(null),
    [reason, setReason] = useState(""),
    [confirm, setConfirm] = useState(false),
    [notice, setNotice] = useState(""),
    [entitlement, setEntitlement] = useState<Entitlement | null>(null),
    [grants, setGrants] = useState<Grant[]>([]),
    [grantKind, setGrantKind] = useState("credits"),
    [grantAmount, setGrantAmount] = useState("100"),
    [grantPlanKey, setGrantPlanKey] = useState("plus"),
    [grantNote, setGrantNote] = useState(""),
    [grantConfirm, setGrantConfirm] = useState(false),
    [warnings, setWarnings] = useState<string[]>([]);
  const pendingGrantId = useRef("");
  const resetGrantOperation = () => {
    pendingGrantId.current = "";
  };
  useEffect(() => {
    const c = new AbortController();
    setBusy(true);
    setError("");
    featureRequest(
      "community",
      { action: "inbox", page, status: filter },
      { ...options, signal: c.signal },
    )
      .then((d) => {
        if (!c.signal.aborted) {
          setItems(d.items || []);
          setWarnings(d.warnings || []);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!c.signal.aborted) setBusy(false);
      });
    return () => c.abort();
  }, [page, filter, accessToken]);
  async function lookup(value = query) {
    setBusy(true);
    setError("");
    setAccount(null);
    setConfirm(false);
    setReason("");
    resetGrantOperation();
    try {
      const d = await featureRequest(
        "community",
        { action: "lookup", query: value },
        options,
      );
      setAccount(d.accounts[0] || null);
      setEntitlement(d.entitlement || null);
      setGrants(d.grants || []);
      setWarnings(d.warnings || []);
      setGrantConfirm(false);
      setGrantNote("");
      if (!d.accounts.length) setError("未找到该账号，请核对完整邮箱或账号 ID");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function resolve(item: Item) {
    setBusy(true);
    setError("");
    try {
      await featureRequest(
        "community",
        {
          action: "resolve",
          id: item.id,
          status: item.status === "open" ? "resolved" : "open",
        },
        options,
      );
      const d = await featureRequest(
        "community",
        { action: "inbox", page, status: filter },
        options,
      );
      setItems(d.items);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const grantMode =
    grantKind === "plan" ? planMode(entitlement, grantPlanKey) : "credits";
  async function grant() {
    if (!account || !grantConfirm) return;
    const credits = grantKind === "credits";
    const amount = Number.parseInt(grantAmount, 10);
    if (credits && (!Number.isInteger(amount) || amount < 1)) {
      setError("请填写正整数额度");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    if (!pendingGrantId.current) pendingGrantId.current = crypto.randomUUID();
    const grantId = pendingGrantId.current;
    try {
      const d = await featureRequest(
        "community",
        credits
          ? {
              action: "grantCredits",
              grantId,
              userId: account.user_id,
              amount,
              note: grantNote,
            }
          : {
              action: "grantPlan",
              grantId,
              userId: account.user_id,
              planKey: grantPlanKey,
              note: grantNote,
              allowDowngrade: grantMode === "downgrade",
            },
        options,
      );
      setEntitlement(d.entitlement || null);
      const endsAt = d.entitlement?.period_ends_at
        ? new Date(d.entitlement.period_ends_at).toLocaleString()
        : "";
      setNotice(
        credits
          ? `已发放 ${amount} 点额度，该账号补充包余额现在是 ${d.topupBalance}。`
          : d.mode === "renew"
            ? paperUiCopy.renewed(endsAt)
            : d.mode === "downgrade"
              ? paperUiCopy.downgraded(PLAN_LABELS[grantPlanKey], endsAt)
              : paperUiCopy.granted(PLAN_LABELS[grantPlanKey]),
      );
      setGrantConfirm(false);
      setGrantNote("");
      resetGrantOperation();
      const fresh = await featureRequest(
        "community",
        { action: "lookup", query: account.user_id },
        options,
      );
      setGrants(fresh.grants || []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function restrict() {
    if (!account || !confirm) return;
    setBusy(true);
    setError("");
    try {
      await featureRequest(
        "community",
        {
          action: "restrict",
          userId: account.user_id,
          banned: !account.banned,
          reason,
        },
        options,
      );
      setAccount({ ...account, banned: !account.banned, reason });
      setNotice(
        account.banned
          ? "账号已解封，可以恢复使用服务。"
          : "账号已封禁，后续服务器请求将被拒绝。",
      );
      setConfirm(false);
      setReason("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="community-panel" aria-labelledby="moderation-title">
      <h2 id="moderation-title">反馈与账号管理</h2>
      <p>{paperUiCopy.moderationRetention}</p>
      <div className="community-actions">
        <label htmlFor="feedback-filter">反馈收件箱</label>
        <select
          id="feedback-filter"
          className="msc-input"
          value={filter}
          disabled={busy}
          onChange={(e) => {
            setFilter(e.target.value);
            setPage(0);
          }}
        >
          <option value="open">待处理</option>
          <option value="resolved">已处理</option>
          <option value="all">全部</option>
        </select>
      </div>
      {!items.length && <p>{busy ? "正在读取…" : "当前没有反馈。"}</p>}
      {items.map((item) => (
        <article key={item.id} className="community-row">
          <div className="community-actions">
            <strong>
              {
                {
                  bug: "使用问题",
                  suggestion: "功能建议",
                  appeal: "账号申诉",
                  other: "其他反馈",
                }[item.category]
              }
            </strong>
            <time>{new Date(item.created_at).toLocaleString()}</time>
          </div>
          <p className="community-message">{item.message}</p>
          <p className="community-account-identity">
            邮箱：{item.email} · 账号 ID：{item.user_id}
          </p>
          <div className="community-actions">
            <button
              className="msc-btn msc-btn-ghost msc-btn-sm community-user"
              disabled={busy}
              onClick={() => {
                setQuery(item.user_id);
                void lookup(item.user_id);
              }}
            >
              查看账号 {item.user_id}
            </button>
            <button
              className="msc-btn msc-btn-ghost msc-btn-sm"
              disabled={busy}
              onClick={() => resolve(item)}
            >
              {item.status === "open" ? "标记已处理" : "重新打开"}
            </button>
          </div>
        </article>
      ))}
      <div className="community-actions">
        <button
          className="msc-btn msc-btn-ghost msc-btn-sm"
          disabled={!page || busy}
          onClick={() => setPage(page - 1)}
        >
          上一页
        </button>
        <span>第 {page + 1} 页</span>
        <button
          className="msc-btn msc-btn-ghost msc-btn-sm"
          disabled={items.length < 20 || busy}
          onClick={() => setPage(page + 1)}
        >
          下一页
        </button>
      </div>
      <h3>查找账号</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void lookup();
        }}
      >
        <label htmlFor="account-query">完整邮箱或账号 ID</label>
        <div className="community-actions">
          <input
            id="account-query"
            className="msc-input"
            required
            maxLength={254}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setAccount(null);
              setConfirm(false);
            }}
          />
          <button
            className="msc-btn msc-btn-ghost"
            disabled={busy || !query.trim()}
          >
            查找
          </button>
        </div>
      </form>
      {account && (
        <div className="community-row">
          <strong>{account.email}</strong>
          <p>
            {account.banned ? "已封禁" : "正常"}
            {account.reason ? ` · 最近处理原因：${account.reason}` : ""}
          </p>
          <label htmlFor="restriction-reason">
            {account.banned ? "解封" : "封禁"}原因
          </label>
          <textarea
            id="restriction-reason"
            className="msc-textarea"
            rows={2}
            minLength={3}
            maxLength={500}
            value={reason}
            disabled={busy}
            onChange={(e) => {
              setReason(e.target.value);
              setConfirm(false);
            }}
          />
          <label className="community-confirm">
            <input
              type="checkbox"
              checked={confirm}
              disabled={busy}
              onChange={(e) => setConfirm(e.target.checked)}
            />
            我已核对账号，确认{account.banned ? "解封" : "封禁"}此账号
          </label>
          <button
            className={`msc-btn ${account.banned ? "msc-btn-primary" : "msc-btn-red"}`}
            disabled={busy || !confirm || reason.trim().length < 3}
            onClick={restrict}
          >
            {busy ? "正在保存…" : account.banned ? "确认解封" : "确认封禁"}
          </button>
        </div>
      )}
      {warnings.map((warning) => (
        <p role="alert" className="community-error" key={warning}>
          {warning}
        </p>
      ))}
      {account && (
        <div className="community-row">
          <strong>发放额度 / 开通订阅</strong>
          <p>
            当前：
            {entitlement
              ? `${entitlement.unlocked ? "永久权益" : PLAN_LABELS[entitlement.plan_key] || entitlement.plan_key} · 月度额度 ${
                  entitlement.quota_limit === null
                    ? "不限"
                    : `${entitlement.quota_used}/${entitlement.quota_limit}`
                } · 补充包余额 ${entitlement.topup_balance} · ${
                  entitlement.period_ends_at
                    ? paperUiCopy.validUntil(new Date(entitlement.period_ends_at).toLocaleString())
                    : "无订阅周期"
                }`
              : "这个账号还没有权益记录，发放后会自动建立"}
          </p>
          <div className="community-actions">
            <label htmlFor="grant-kind">发放内容</label>
            <select
              id="grant-kind"
              className="msc-input"
              value={grantKind}
              disabled={busy}
              onChange={(e) => {
                setGrantKind(e.target.value);
                setGrantConfirm(false);
                resetGrantOperation();
              }}
            >
              <option value="credits">额度（补充包余额，永久有效）</option>
              <option value="plan">订阅套餐</option>
            </select>
            {grantKind === "credits" ? (
              <input
                id="grant-amount"
                className="msc-input"
                type="text"
                inputMode="numeric"
                aria-label="发放额度数量"
                value={grantAmount}
                disabled={busy}
                onChange={(e) => {
                  setGrantAmount(e.target.value.replace(/[^0-9]/g, ""));
                  setGrantConfirm(false);
                  resetGrantOperation();
                }}
              />
            ) : (
              <select
                id="grant-plan"
                className="msc-input"
                aria-label="选择订阅套餐"
                value={grantPlanKey}
                disabled={busy}
                onChange={(e) => {
                  setGrantPlanKey(e.target.value);
                  setGrantConfirm(false);
                  resetGrantOperation();
                }}
              >
                <option value="plus">旧版 Plus</option>
                <option value="pro">旧版 Pro</option>
                <option value="max">Pro</option>
              </select>
            )}
          </div>
          <label htmlFor="grant-note">备注（可不填，只写进发放记录）</label>
          <textarea
            id="grant-note"
            className="msc-textarea"
            rows={2}
            maxLength={500}
            value={grantNote}
            disabled={busy}
            onChange={(e) => {
              setGrantNote(e.target.value);
              resetGrantOperation();
            }}
          />
          {grantKind === "plan" && grantMode === "lifetime" && (
            <p role="alert" className="community-error">
              这个账号是永久权益。发放月度套餐会收回该权益，因此这里不允许操作。
            </p>
          )}
          {grantKind === "plan" && grantMode === "renew" && (
            <p>
              {paperUiCopy.renewNotice(PLAN_LABELS[grantPlanKey])}
            </p>
          )}
          {grantKind === "plan" && grantMode === "downgrade" && (
            <p role="alert" className="community-error">
              {paperUiCopy.downgradeNotice(PLAN_LABELS[entitlement?.plan_key || ""] || entitlement?.plan_key || "", PLAN_LABELS[grantPlanKey], entitlement?.quota_used ?? 0)}
            </p>
          )}
          <label className="community-confirm">
            <input
              type="checkbox"
              checked={grantConfirm}
              disabled={busy || grantMode === "lifetime"}
              onChange={(e) => {
                setGrantConfirm(e.target.checked);
                if (!e.target.checked) resetGrantOperation();
              }}
            />
            我已核对账号 {account.email}，确认
            {grantKind === "credits"
              ? `发放 ${grantAmount || 0} 点额度`
              : grantMode === "renew"
                ? `为 ${PLAN_LABELS[grantPlanKey]} 续期一个月`
                : grantMode === "downgrade"
                  ? `降级到 ${PLAN_LABELS[grantPlanKey]}`
                  : `开通 ${PLAN_LABELS[grantPlanKey]}`}
          </label>
          <button
            className={`msc-btn ${grantMode === "downgrade" ? "msc-btn-red" : "msc-btn-primary"}`}
            disabled={
              busy ||
              !grantConfirm ||
              grantMode === "lifetime" ||
              (grantKind === "credits" && !grantAmount.trim())
            }
            onClick={grant}
          >
            {busy
              ? "正在发放…"
              : grantMode === "downgrade"
                ? "确认降级"
                : "确认发放"}
          </button>
          <p>发放立即生效，不经过付款订单，也不能撤销，请先核对账号。</p>
          {grants.length > 0 && (
            <details>
              <summary>这个账号的发放记录（最近 {grants.length} 条）</summary>
              {grants.map((item, index) => (
                <p className="community-message" key={index}>
                  {new Date(item.created_at).toLocaleString()} ·{" "}
                  {item.kind === "credits"
                    ? `额度 ${item.amount}`
                    : `订阅 ${PLAN_LABELS[item.plan_key || ""] || item.plan_key}`}
                  {item.status === "done" ? "" : " · 未完成"}
                  {item.note ? ` · ${item.note}` : ""}
                </p>
              ))}
            </details>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="community-error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
