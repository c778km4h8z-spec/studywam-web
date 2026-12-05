import { AccountDeletionContext } from "../account/AccountDeletionContext.ts";
import AccountDeletionProgress from "../account/AccountDeletionProgress.tsx";
import { ACCOUNT_DELETE_CONFIRMATION } from "../../shared/accountDeletion.ts";
import { useEffect, useState, type ReactNode } from "react";
import { useFeatureAuth } from "./useFeatureAuth.ts";
import { featureRequest } from "./request.ts";
import { clearAccountLocalData } from "./accountData.ts";
import RestrictedAccountPage, {
  type RestrictedState,
} from "./RestrictedAccountPage.tsx";

/**
 * 账号封禁的界面拦截。
 *
 * 这里不再挡一屏“正在确认账号状态”：封禁是极个别事件，让每个普通用户每次
 * 打开都多等一次莫名其妙的加载不划算。改成先照常进主界面，状态查回来是封禁
 * 再整屏替换成封禁说明。真正的拦截本来就在服务端（各函数的 assertAccountActive
 * 和 study_records 上的 account_must_be_active 策略），被封的账号即使短暂看到
 * 界面也调不动任何接口。
 */
export default function AccountAccessGate({
  children,
}: {
  children: ReactNode;
}) {
  const { accessToken, refreshSession, user } = useFeatureAuth();
  const owner = user as { id: string };
  const [deleting, setDeleting] = useState(false);
  const [state, setState] = useState<RestrictedState | null>(null),
    [retry, setRetry] = useState(0);

  useEffect(() => {
    const c = new AbortController();
    let pending = false;
    async function check() {
      if (pending || c.signal.aborted) return;
      pending = true;
      try {
        const d = await featureRequest(
          "account-status",
          { action: "status" },
          { accessToken, getSession: refreshSession, signal: c.signal },
        );
        if (!c.signal.aborted) setState(d);
      } catch {
        // 查不到状态不拦人：服务端仍然会拒绝被封账号的每一次调用，
        // 这里失败就当作未知，下一轮轮询再查。
      } finally {
        pending = false;
      }
    }
    void check();
    const timer = setInterval(check, 60000);
    const focus = () => {
      if (document.visibilityState === "visible") void check();
    };
    document.addEventListener("visibilitychange", focus);
    return () => {
      c.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", focus);
    };
  }, [accessToken, refreshSession, retry, owner.id]);

  const banned = state?.banned === true;
  const purgedAt = banned ? state?.purgedAt || "" : "";

  // 90 天保留期到了、线上资料已清理时，本地副本也要跟着清。
  // 放在渲染出封禁页之后才清：主界面还挂着的时候清，它可能把内存里的旧数据
  // 再写回 localStorage，等于没清干净。purged_at 只会出现在被封账号上，
  // 所以“已经切到封禁页”和“该清了”天然是同一时刻。
  useEffect(() => {
    if (!purgedAt) return;
    const marker = `studywam-purged:${owner.id}`;
    if (localStorage.getItem(marker) === purgedAt) return;
    void clearAccountLocalData(owner.id)
      .then(() => localStorage.setItem(marker, purgedAt))
      .catch(() => {
        // 清理失败就不写标记，下一轮轮询会再试一次。
      });
  }, [purgedAt, owner.id]);

  if (deleting || state?.deleting) return <AccountDeletionProgress autoStart={deleting} />;
  if (state && banned)
    return (
      <RestrictedAccountPage
        state={state}
        onRetry={() => setRetry(retry + 1)}
      />
    );
  return <AccountDeletionContext.Provider value={confirmation => { if (confirmation === ACCOUNT_DELETE_CONFIRMATION) setDeleting(true); }}>{children}</AccountDeletionContext.Provider>;
}
