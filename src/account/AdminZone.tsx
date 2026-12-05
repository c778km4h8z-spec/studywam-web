import FreeModelUsage from "./FreeModelUsage.tsx";
import MaxGiftAdminSwitch from "./MaxGiftAdminSwitch.tsx";
import { ShieldCheck } from "lucide-react";
import ModerationPanel from "../community/ModerationPanel.tsx";

/** 「我的」页底部的管理员区（只有管理员看得到，按计划 D5 不做英文）。 */
export default function AdminZone({
  userId,
  allFreeMode,
  productModeSaving,
  productModeError,
  onProductModeChange,
  onOpenAdmin,
}: {
  userId?: string;
  allFreeMode: boolean;
  productModeSaving: boolean;
  productModeError: string;
  onProductModeChange?: (allFree: boolean) => void;
  onOpenAdmin?: () => void;
}) {
  return (
    <section className="my-section my-admin-zone">
      <div className="my-section-heading">
        <div>
          <span className="my-kicker">管理员工具</span>
          <h2>后台管理</h2>
        </div>
      </div>
      <p className="my-footnote">仅管理员账号可见。</p>

      <div className="my-admin-setting">
        <div>
          <strong>内测免费模式</strong>
          <span>
            {allFreeMode
              ? "已开启：隐藏订阅入口，全部学习功能和云备份免费。"
              : "已关闭：使用正式套餐、AI 用量和订阅规则。"}
          </span>
        </div>
        <label className="my-mode-switch">
          <input
            type="checkbox"
            checked={allFreeMode}
            disabled={productModeSaving}
            onChange={(event) => onProductModeChange?.(event.target.checked)}
            aria-label="切换内测免费模式"
          />
          <span className="my-mode-switch-track" aria-hidden="true" />
        </label>
      </div>
      {productModeSaving && <p className="my-mode-status" aria-live="polite">正在切换全站模式…</p>}
      {productModeError && <p className="my-error" role="alert">{productModeError}</p>}

      <MaxGiftAdminSwitch key={userId} />
      <FreeModelUsage key={`memory-review-${userId}`} />

      <div className="my-admin-review">
        <div>
          <strong>付款审核</strong>
          <span>核对微信实际到账并处理订单。</span>
        </div>
        <button type="button" className="my-action-button my-admin-review-button" onClick={onOpenAdmin}>
          <ShieldCheck size={15} /> 打开付款审核
        </button>
      </div>

      <details className="my-admin-disclosure">
        <summary>反馈与账号管理</summary>
        <ModerationPanel key={`admin-${userId}`} />
      </details>
    </section>
  );
}
