import { maxGiftPurchasesQueued } from "../../shared/maxGift.ts";
import { Link, useLocation } from "react-router-dom";
import { maxGiftCopy } from "../copy/maxGift.ts";
import Squiggle from "../ui/Squiggle.tsx";
import PencilFrame from "../ui/PencilFrame.tsx";
import "../paper-utility.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, CSSProperties } from "react";
import {
  Check,
  CreditCard,
  ImagePlus,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import PaymentGate from "../payment/PaymentGate.tsx";
import { paymentRequest } from "../payment/api.ts";
import { useAuth } from "../auth/AuthContext.tsx";
import {
  PLAN_CATALOG,
  TOPUP_CATALOG,
  TOPUP_KEYS,
  planForKey,
  upgradeAmountCents,
  planOnSale,
  SELLABLE_PLAN_KEYS,
} from "../../shared/billing.ts";
import type { PlanKey } from "../../shared/billing.ts";
import { subscriptionCopy } from "../copy/subscription.ts";
import { billingCopy } from "../copy/billing.ts";

// Paid plans a current subscription can be on (Plus and Pro are no longer sold but still run until they end).
const PAID_PLAN_ORDER: string[] = ["plus", "pro", "max"];
const RETIRED_PLAN_KEYS: string[] = ["plus", "pro"];

const PAYMENT_QR_BY_OPTION: Record<string, { qrPath: string; amountCents: number }> = {
  "plus:new": { qrPath: "/payment-qr.png", amountCents: 990 },
  "pro:new": { qrPath: "/payment-qr-pro.jpg", amountCents: 1990 },
  "max:new": { qrPath: "/payment-qr-max.jpg", amountCents: 4990 },
  "pro:upgrade:plus": { qrPath: "/payment-qr-plus-to-pro.jpg", amountCents: 1000 },
  "max:upgrade:plus": { qrPath: "/payment-qr-plus-to-max.jpg", amountCents: 4000 },
  "max:upgrade:pro": { qrPath: "/payment-qr-pro-to-max.jpg", amountCents: 3000 },
};

// 三档补充包各自独立的收款码；文件还没放进 public/ 之前，PaymentGate 会自动显示
// "收款码暂时无法显示"，不影响功能，等图片文件到位后会自动生效。
const TOPUP_QR_BY_KEY: Record<string, string> = {
  small: "/payment-qr-topup-small.jpg",
  medium: "/payment-qr-topup-medium.jpg",
  large: "/payment-qr-topup-large.jpg",
};

interface PlanBenefit {
  tone: string;
  title: string;
  detail?: string;
}

interface PlanDetails {
  // lucide 图标的 size 允许 number | string，这里按图标组件能接受的最宽形状收。
  icon: ComponentType<{ size?: number | string }>;
  accent: string;
  tagline: string;
  quota: string;
  benefits: PlanBenefit[];
  // summary / description / note 目前各档都没写，但渲染里按存在性判断，留可选。
  summary?: string;
  description?: string;
  note?: string;
}

const PLAN_STYLE: Record<string, { icon: PlanDetails["icon"]; accent: string }> = {
  free: { icon: Sparkles, accent: "warm" },
  plus: { icon: Sparkles, accent: "warm" },
  pro: { icon: Zap, accent: "blue" },
  max: { icon: CreditCard, accent: "green" },
};

const PLAN_DETAILS: Record<string, PlanDetails> = Object.fromEntries(Object.entries(PLAN_STYLE).map(([key, style]) => [key, {
  ...style,
  tagline: billingCopy.taglines[key] || "",
  quota: subscriptionCopy.plans[key].quota,
  benefits: subscriptionCopy.plans[key].benefits.map((benefit) => ({ ...benefit })),
}]));

interface PaymentOption {
  qrPath: string;
  amountCents: number;
  planKey: string;
  paymentKind: string;
}

function optionFor(currentPlanKey: string, targetPlanKey: string): PaymentOption | null {
  if (!planOnSale(targetPlanKey)) return null;
  const target = planForKey(targetPlanKey);
  if (currentPlanKey === "lifetime" || currentPlanKey === "max") return null;
  if (currentPlanKey === targetPlanKey) return null;

  const paymentKind = PAID_PLAN_ORDER.includes(currentPlanKey) ? "upgrade" : "new";
  const optionKey = paymentKind === "upgrade"
    ? `${targetPlanKey}:upgrade:${currentPlanKey}`
    : `${targetPlanKey}:new`;
  const option = PAYMENT_QR_BY_OPTION[optionKey];
  if (!option) return null;
  return {
    ...option,
    planKey: targetPlanKey,
    paymentKind,
    amountCents: upgradeAmountCents(currentPlanKey, targetPlanKey) || target.priceCents,
  };
}

// 权益记录的字段由后端/本地解析决定，本页只读用到的那几项；用索引签名放开其余字段。
interface EntitlementRecord {
  accessMode?: string;
  effectivePlanKey?: string;
  planKey?: string;
  pendingAdvanceApplied?: unknown;
  pendingAdvance?: { planKey?: string; planLabel?: string };
  [key: string]: unknown;
}

export default function SubscriptionPage({
  entitlement = {},
  onActivated,
  onEntitlementChanged,
  notice = "",
}: {
  entitlement?: EntitlementRecord;
  onActivated?: () => void;
  onEntitlementChanged?: () => void;
  notice?: string;
}) {
  const currentPlanKey = entitlement?.accessMode === "local_unlimited"
    ? "max"
    : entitlement?.effectivePlanKey || entitlement?.planKey || "free";
  const giftActive = maxGiftPurchasesQueued(entitlement.maxGiftEndsAt, entitlement.maxGiftQueueEndsAt);
  const purchasePlanKey = giftActive ? "free" : currentPlanKey;
  // On sale: Free and Pro (key "max"). A Plus or old Pro holder also sees their own plan, to upgrade from it.
  const PLAN_ORDER: string[] = ["free", ...(RETIRED_PLAN_KEYS.includes(currentPlanKey) ? [currentPlanKey] : []), ...SELLABLE_PLAN_KEYS];
  const retiredPlan = !giftActive && RETIRED_PLAN_KEYS.includes(currentPlanKey);
  // Tabs, the wide grid and the phone carousel size themselves to however many plans are shown.
  const planCountStyle = { "--plan-count": PLAN_ORDER.length } as CSSProperties;
  const defaultSelection = PLAN_ORDER.includes(currentPlanKey) ? currentPlanKey : "max";
  const pendingAdvance = entitlement?.pendingAdvanceApplied && entitlement?.pendingAdvance
    ? entitlement.pendingAdvance
    : null;
  const { accessToken, refreshSession, clearSession } = useAuth();
  const [selectedPlanKey, setSelectedPlanKey] = useState(defaultSelection);
  const [selectedTopupKey, setSelectedTopupKey] = useState<string | null>(null);
  const location = useLocation();
  const existingOrderId = new URLSearchParams(location.search).get("order");
  const topupLookupKeyRef = useRef("");
  const paymentAuth = {
    accessToken,
    getSession: refreshSession,
    onAuthFailure: clearSession,
  };

  useEffect(() => {
    setSelectedPlanKey(defaultSelection);
  }, [defaultSelection]);

  const selectedPlanIndex = Math.max(0, PLAN_ORDER.indexOf(selectedPlanKey));
  const planTouchStart = useRef<{ x: number; y: number } | null>(null);

  const handlePlanTouchStart = (event: React.TouchEvent) => {
    const touch = event.touches[0];
    planTouchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  };

  const handlePlanTouchEnd = (event: React.TouchEvent) => {
    const start = planTouchStart.current;
    planTouchStart.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x, dy = touch.clientY - start.y;
    // Only a deliberate sideways swipe changes the plan. Scrolling the page down over a card drifts sideways too; that
    // used to count as a swipe and dropped the Max selection back to Free (and its payment code with it).
    if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const nextIndex = dx < 0
      ? Math.min(PLAN_ORDER.length - 1, selectedPlanIndex + 1)
      : Math.max(0, selectedPlanIndex - 1);
    if (nextIndex !== selectedPlanIndex) setSelectedPlanKey(PLAN_ORDER[nextIndex]);
  };

  // 补充包的订单卡片只有选中某一档才会渲染。已经是 max 的用户没有可升级的套餐，
  // 万一他留下了一笔未完成补充包订单，不主动选一次就完全看不到那张卡片，也就
  // 找不到取消/补图的入口。这里开页时问一次：有待核对的补充包订单就自动选中它，
  // 把出口直接摆到眼前。只读查询，不会创建任何订单。
  useEffect(() => {
    if (!accessToken) return undefined;
    const requestKey = accessToken;
    if (topupLookupKeyRef.current === requestKey) return undefined;
    topupLookupKeyRef.current = requestKey;
    (async () => {
      try {
        const data = await paymentRequest("getMyOrder", { topup: true }, paymentAuth);
        if (topupLookupKeyRef.current !== requestKey) return;
        // paymentRequest 只保证返回对象；这里按本页关心的字段收窄。
        const order = data.order as { status?: string; topupKey?: string } | undefined;
        if (["created", "pending_review"].includes(order?.status || "") && order?.topupKey) {
          setSelectedTopupKey((current) => current || order.topupKey || null);
        }
      } catch {
        // 查不到就算了，用户仍然可以自己点开任意一档看到那张卡片
      }
    })();
    return undefined;
  }, [accessToken]);

  const selectedPlan = planForKey(selectedPlanKey as PlanKey);
  const selectedPlanLabel = billingCopy.plans[selectedPlan.key] || selectedPlan.label;
  const pendingPlanKey = pendingAdvance?.planKey && PAID_PLAN_ORDER.includes(pendingAdvance.planKey)
    ? pendingAdvance.planKey
    : null;
  const pendingPaymentOption: PaymentOption | null = pendingPlanKey
    ? {
        ...PAYMENT_QR_BY_OPTION[`${pendingPlanKey}:new`],
        planKey: pendingPlanKey,
        paymentKind: "new",
      }
    : null;
  const paymentOption = useMemo(
    () => optionFor(purchasePlanKey, selectedPlanKey),
    [purchasePlanKey, selectedPlanKey]
  );
  const samePlan = !giftActive && currentPlanKey === selectedPlanKey;
  const higherPlanAlreadyActive = !giftActive && PLAN_ORDER.includes(currentPlanKey)
    && PLAN_ORDER.indexOf(selectedPlanKey) < PLAN_ORDER.indexOf(currentPlanKey);

  if (existingOrderId) return <div className="subscription-page">
    <h1>{maxGiftCopy.orderTitle}</h1>
    <PaymentGate key={existingOrderId} existingOrderId={existingOrderId}
      onActivated={onActivated} onEntitlementChanged={onEntitlementChanged} />
    <Link className="msc-btn msc-btn-ghost" to="/account#max-gift">{maxGiftCopy.returnToGift}</Link>
  </div>;

  return (
    <div className="subscription-page paper-utility-page">
      {giftActive && <p role="note">{maxGiftCopy.queuedPurchase}</p>}
      <div className="subscription-heading-row">
        <div>
          <h1 className="subscription-title">{subscriptionCopy.title}</h1>
        </div>
      </div>

      {notice && <div className="subscription-notice" role="status">{notice}</div>}
      {retiredPlan && <p className="subscription-notice" role="note">{subscriptionCopy.legacyPlan(billingCopy.plans[currentPlanKey] || currentPlanKey)}</p>}

      <div className="subscription-plan-tabs" role="tablist" aria-label={subscriptionCopy.tabsLabel} style={planCountStyle}>
        {PLAN_ORDER.map((key) => {
          const isSelected = selectedPlanKey === key;
          return (
            <button
              type="button"
              key={key}
              role="tab"
              aria-selected={isSelected}
              className="subscription-plan-tab"
              onClick={() => setSelectedPlanKey(key)}
            >
              {billingCopy.plans[key] || PLAN_CATALOG[key as PlanKey].label}
            </button>
          );
        })}
      </div>

      <div
        className="subscription-plan-carousel"
        onTouchStart={handlePlanTouchStart}
        onTouchEnd={handlePlanTouchEnd}
      >
        <div
          className="subscription-grid subscription-plan-grid"
          data-selected-index={selectedPlanIndex}
          style={{ ...planCountStyle, "--plan-index": selectedPlanIndex } as CSSProperties}
          role="list"
          aria-label={subscriptionCopy.plansLabel}
        >
          {PLAN_ORDER.map((key) => {
            const plan = PLAN_CATALOG[key as PlanKey];
            const details = PLAN_DETAILS[key];
            const Icon = details.icon;
            const isCurrent = currentPlanKey === key;
            const isSelected = selectedPlanKey === key;
            const isLower = higherPlanAlreadyActive && key === selectedPlanKey;
            return (
              <article key={key} role="listitem" className="subscription-card-wrap">
                <button
                  type="button"
                  className={`subscription-card ${details.accent}${isSelected ? " selected" : ""}${isCurrent ? " current" : ""}${isLower ? " unavailable" : ""}`}
                  onClick={() => setSelectedPlanKey(key)}
                  aria-pressed={isSelected}
                >
                  <PencilFrame inset={10} />
                  <span className="subscription-card-topline">
                    <span className="subscription-plan-icon"><Icon size={18} /></span>
                    {isCurrent && <span className="subscription-current-label">{subscriptionCopy.current}</span>}
                  </span>
                  <span className="subscription-plan-name">{billingCopy.plans[key] || plan.label}</span>
                  <span className="subscription-plan-price"><strong>¥{(plan.priceCents / 100).toFixed(plan.priceCents ? 1 : 0)}</strong><small>{plan.priceCents ? subscriptionCopy.perPeriod : ""}</small></span>
                  <span className="subscription-plan-tagline">{details.tagline}</span>
                  <span className="subscription-card-quota">{details.quota}</span>
                  {details.summary
                    ? <span className="subscription-card-summary">{details.summary}</span>
                    : <span className="subscription-card-summary is-empty" aria-hidden="true">&nbsp;</span>}
                  {details.description
                    ? <span className="subscription-card-description">{details.description}</span>
                    : <span className="subscription-card-description is-empty" aria-hidden="true">&nbsp;</span>}
                  <span className="subscription-bullets">
                    {details.benefits.map((benefit) => (
                      <span key={`${benefit.tone}-${benefit.title}`} className={`subscription-bullet ${benefit.tone}`}>
                        {benefit.title.startsWith("✅")
                          ? null
                          : benefit.tone === "negative"
                            ? <X size={13} />
                            : <Check size={13} />}
                        <span className="subscription-bullet-copy">
                          <strong>{benefit.title}</strong>
                          {benefit.detail && <small>{benefit.detail}</small>}
                        </span>
                      </span>
                    ))}
                  </span>
                  {details.note && <span className="subscription-card-note">{details.note}</span>}
                </button>
              </article>
            );
          })}
        </div>
      </div>

      <div className="subscription-selection">
        <div className="subscription-selection-heading">
          <div>
            <h2>{subscriptionCopy.selectionTitle(selectedPlanLabel, `¥${(selectedPlan.priceCents / 100).toFixed(selectedPlan.priceCents ? 1 : 0)}`, Boolean(selectedPlan.priceCents))}</h2>
          </div>
          {selectedPlan.canUploadImages && <span className="subscription-image-note"><ImagePlus size={14} /> {subscriptionCopy.imageNote(selectedPlan.maxImagesPerTurn)}</span>}
        </div>

        {entitlement?.accessMode === "local_unlimited" ? (
          <div className="subscription-state-message">
            <Check size={18} /> {subscriptionCopy.localDev}
          </div>
        ) : (entitlement?.effectivePlanKey || entitlement?.planKey) === "lifetime" ? (
          <div className="subscription-state-message">
            <Check size={18} /> {subscriptionCopy.lifetime}
          </div>
        ) : selectedPlanKey === "free" ? (
          <div className="subscription-state-message">
            <Check size={18} /> {subscriptionCopy.free}
          </div>
        ) : pendingPaymentOption && pendingAdvance && samePlan ? (
          <PaymentGate
            key={`pending-${pendingPlanKey}`}
            planKey={pendingPaymentOption.planKey}
            paymentKind={pendingPaymentOption.paymentKind}
            planLabel={pendingAdvance.planLabel || selectedPlanLabel}
            qrPath={pendingPaymentOption.qrPath}
            amountCents={pendingPaymentOption.amountCents}
            onActivated={onActivated}
            onEntitlementChanged={onEntitlementChanged}
          />
        ) : samePlan ? (
          <div className="subscription-state-message">
            <Check size={18} /> {selectedPlanKey === PLAN_ORDER[PLAN_ORDER.length - 1] ? subscriptionCopy.samePlanTop(selectedPlanLabel) : subscriptionCopy.samePlan(selectedPlanLabel)}
          </div>
        ) : higherPlanAlreadyActive ? (
          <div className="subscription-state-message">{subscriptionCopy.noDowngrade}</div>
        ) : paymentOption ? (
          <PaymentGate queuedSubscription={giftActive}
            key={`${paymentOption.planKey}-${paymentOption.paymentKind}-${currentPlanKey}`}
            planKey={paymentOption.planKey}
            paymentKind={paymentOption.paymentKind}
            planLabel={selectedPlanLabel}
            qrPath={paymentOption.qrPath}
            amountCents={paymentOption.amountCents}
            onActivated={onActivated}
            onEntitlementChanged={onEntitlementChanged}
          />
        ) : (
          <div className="subscription-state-message subscription-state-error">
            {subscriptionCopy.noPaymentOption}
          </div>
        )}
      </div>

      {entitlement?.accessMode !== "local_unlimited" && (entitlement?.effectivePlanKey || entitlement?.planKey) !== "lifetime" && (
        <div className="subscription-topup-section">
          <div className="subscription-heading-row">
            <div>
              <h2 className="subscription-section-title">{subscriptionCopy.topupsTitle}<Squiggle width={90}/></h2>
              <p className="subscription-lead">
                {subscriptionCopy.topupsLead}
              </p>
            </div>
          </div>

          <div className="subscription-grid" role="list" aria-label={subscriptionCopy.topupsLabel}>
            {TOPUP_KEYS.map((key) => {
              const topup = TOPUP_CATALOG[key];
              const isSelected = selectedTopupKey === key;
              return (
                <button
                  type="button"
                  key={key}
                  role="listitem"
                  className={`subscription-card${isSelected ? " selected" : ""}`}
                  onClick={() => setSelectedTopupKey(isSelected ? null : key)}
                  aria-pressed={isSelected}
                >
                  <span className="subscription-plan-name">{billingCopy.topups[key] || topup.label}</span>
                  <span className="subscription-plan-price"><strong>¥{(topup.priceCents / 100).toFixed(1)}</strong></span>
                  <span className="subscription-plan-tagline">
                    {subscriptionCopy.topupLine(billingCopy.topupTaglines[key] || "")}
                  </span>
                </button>
              );
            })}
          </div>

          {selectedTopupKey && (
            <PaymentGate
              key={`topup-${selectedTopupKey}`}
              topupKey={selectedTopupKey}
              planLabel={billingCopy.topups[selectedTopupKey] || TOPUP_CATALOG[selectedTopupKey as keyof typeof TOPUP_CATALOG].label}
              qrPath={TOPUP_QR_BY_KEY[selectedTopupKey] || "/payment-qr.png"}
              amountCents={TOPUP_CATALOG[selectedTopupKey as keyof typeof TOPUP_CATALOG].priceCents}
              onActivated={onActivated}
              onEntitlementChanged={onEntitlementChanged}
            />
          )}
        </div>
      )}

      <p className="subscription-footnote">{subscriptionCopy.footnote}</p>
    </div>
  );
}
