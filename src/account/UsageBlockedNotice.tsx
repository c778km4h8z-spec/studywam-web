import { accountCopy } from "../copy/account.ts";
// 额度耗尽提示由 App 注入进三个对话页面；reason 用最宽的 unknown，
// 让三个页面各自的 reason 类型都能直接传进来。
export interface UsageBlockedNoticeProps {
  reason?: unknown;
  upgradeHint?: string;
  onOpenSubscription?: () => void;
  freePlan?: boolean;
}

// 额度耗尽的两种情况说法完全不同：普通耗尽该引导升级；预支耗尽的用户已经付过
// 钱了，只是在等人工核对，再引导他升级就是二次收费，还会让他以为钱被吞了。
export default function UsageBlockedNotice({ reason, upgradeHint, onOpenSubscription, freePlan = false }: UsageBlockedNoticeProps) {
  if (reason === "advance_pending_exhausted") {
    return (
      <div className="msc-usage-blocked">
        <strong>{accountCopy.advanceExhaustedTitle}</strong>
        <span>{accountCopy.advanceExhaustedBody}</span>
      </div>
    );
  }
  return (
    <div className="msc-usage-blocked">
      <strong>{freePlan ? accountCopy.usageUsedUpFree : accountCopy.usageUsedUp}</strong>
      <span>{freePlan ? accountCopy.usageUsedUpFreeHint : upgradeHint}</span>
      <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={onOpenSubscription}>
        {accountCopy.seePlans}
      </button>
    </div>
  );
}

