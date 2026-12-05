import { MaxGiftSection } from "./MaxGiftProvider.tsx";
import AccountDeletionSection from "./AccountDeletionSection.tsx";
import { intlLocale } from "../i18n/locale.ts";
import { paperUiCopy } from "../copy/paperUi.ts";
import { paperLibraryCopy as paperCopy } from "../copy/paperLibrary.ts";
import FeedbackPanel from "../community/FeedbackPanel.tsx";
import MemoryEntryRow from "../memory/MemoryEntryRow.tsx";
import ConversationSyncStatus from "../cloud/ConversationSyncStatus.tsx";
import { STUDENT_PLAN_ENABLED } from "../studentPlan/studentPlanFeature.ts";
import { studentPlanCopy } from "../copy/studentPlan.ts";
import LanguageSwitch from "../i18n/LanguageSwitch.tsx";
import { languageCopy } from "../copy/language.ts";
import AdminZone from "./AdminZone.tsx";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import {
  type LucideIcon,
  Check,
  ChevronLeft,
  Gauge,
  GraduationCap,
  Languages,
  LifeBuoy,
  LogOut,
  MessageSquare,
  Receipt,
  Trash2,
  Cloud,
  CloudOff,
  Clock3,
  CreditCard,
  ChevronRight,
  BarChart3,
  History,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Users,
  Settings,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { pathForTab } from "../navigation.ts";
import TeacherProfileEditor from "../teammates/TeacherProfileEditor.tsx";
import { TeammateMemoryView } from "../teammates/TeammateMemberEditor.tsx";
import { readRoster, saveRoster, useRoster } from "../teammates/rosterStorage.ts";
import { forgetRosterMemory } from "../../shared/teammateRoster.ts";
import { saveTeacherProfile, useTeacherProfile } from "../teammates/teacherProfile.ts";
import { botProfilesCopy } from "../copy/botProfiles.ts";
import { formatPaymentAmount } from "../payment/api.ts";
import { planForKey, topupForKey } from "../../shared/billing.ts";
import { formatRemainingPercentage, remainingPercentage, topupRemainingPercentage } from "../../shared/usagePercentage.ts";
import { isAllFreeProductMode } from "../../shared/productMode.ts";
import "./account.css";
import "./paperAccount.css";
import { accountCopy } from "../copy/account.ts";
import { appearanceCopy } from "../copy/appearance.ts";
import AppearanceSettings from "../appearance/AppearanceSettings.tsx";
import { billingCopy } from "../copy/billing.ts";
import { NOTION_MCP_ENABLED } from "../notion/feature.ts";
import NotionConnectionCard from "../notion/NotionConnectionCard.tsx";
import { HELP_CENTER_ENABLED } from "../help/helpFeature.ts";
import { HelpAccountActions } from "../help/OnboardingAccountActions.tsx";

const STATUS_LABEL: Record<string, string> = accountCopy.orderStatus;
const LearningStageSettings = lazy(() => import("./LearningStageSettings.tsx"));
const StudentProfilePage = lazy(() => import("../studentPlan/StudentProfilePage.tsx"));

function formatDate(value: unknown, withTime = false): string {
  if (!value) return "—";
  const date = new Date(value as string);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(intlLocale(), withTime
    ? { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }
    : { year: "numeric", month: "numeric", day: "numeric" }
  ).format(date);
}

// 权益记录的字段由后端/本地解析决定，本页只读用到的那几项；用索引签名放开其余字段。
interface EntitlementRecord {
  accessMode?: string;
  effectivePlanKey?: string;
  planKey?: string;
  planLabel?: string;
  usageState?: string;
  topupGranted?: number;
  topupBalance?: number;
  remainingPercent?: number;
  remaining?: number;
  quotaLimit?: number;
  topupRemainingPercent?: number | null;
  pendingAdvance?: { planLabel?: string };
  periodStartedAt?: unknown;
  periodEndsAt?: unknown;
  [key: string]: unknown;
}

interface OrderRecord {
  orderId: string;
  paymentKind?: string;
  planKey?: string;
  topupKey?: string;
  status: string;
  createdAt?: unknown;
  amountCents?: unknown;
  currency?: string;
  [key: string]: unknown;
}

// 云备份摘要通道回的状态；counts 里的项可能缺失，渲染时各自回退到 0。
interface CloudSyncStatus {
  counts?: { mistake?: number; flashcard?: number; history?: number };
  total?: number;
  lastSyncAt?: unknown;
  [key: string]: unknown;
}

interface CloudBackupSummary {
  status?: CloudSyncStatus | null;
  entitled?: boolean;
  expired?: boolean;
  statusLoading?: boolean;
}

function planSummary(entitlement?: EntitlementRecord | null): string {
  if (entitlement?.accessMode === "local_unlimited") return accountCopy.localDev;
  const effectivePlanKey = entitlement?.effectivePlanKey || entitlement?.planKey || "free";
  // 显示名按 key 取当前语言；服务端下发的中文 planLabel 只在 key 未知时兜底。
  return billingCopy.plans[effectivePlanKey] || entitlement?.planLabel || planForKey(effectivePlanKey).label;
}

function paymentTitle(order: OrderRecord): string {
  if (order.paymentKind === "topup") return (topupForKey(order.topupKey) && billingCopy.topups[String(order.topupKey)]) || accountCopy.topupOrder;
  return order.planKey ? billingCopy.plans[planForKey(order.planKey).key] || planForKey(order.planKey).label : accountCopy.subscriptionOrder;
}

function formatCloudSyncTime(value: unknown): string {
  if (!value) return accountCopy.neverSynced;
  const date = new Date(value as string);
  if (Number.isNaN(date.getTime())) return accountCopy.unknownTime;
  return date.toLocaleString(intlLocale(), {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function QuotaCard({ entitlement }: { entitlement?: EntitlementRecord | null }) {
  const effectivePlanKey = entitlement?.effectivePlanKey || entitlement?.planKey;
  const isUnlimited = entitlement?.accessMode === "local_unlimited" || effectivePlanKey === "lifetime";
  const settlementPending = Boolean(entitlement?.usageState && entitlement.usageState !== "settled");
  const topupGranted = Number(entitlement?.topupGranted);
  const topupBalance = Number(entitlement?.topupBalance);
  const hasTopup = (Number.isFinite(topupGranted) && topupGranted > 0)
    || (Number.isFinite(topupBalance) && topupBalance > 0);
  const fallbackTopupGranted = topupGranted > 0 ? topupGranted : topupBalance;
  const periodPercent = !settlementPending && Number.isFinite(Number(entitlement?.remainingPercent))
    ? Number(entitlement?.remainingPercent)
    : settlementPending ? null : remainingPercentage(entitlement?.remaining, entitlement?.quotaLimit);
  const extraPercent = !settlementPending
    && entitlement?.topupRemainingPercent !== null
    && Number.isFinite(Number(entitlement?.topupRemainingPercent))
    ? Number(entitlement?.topupRemainingPercent)
    : settlementPending ? null : topupRemainingPercentage(entitlement?.topupBalance, fallbackTopupGranted);
  return (
    <div className="my-quota-card">
      <div className="my-usage-row">
        <div className="my-stat-head">
          <span>{accountCopy.periodUsage}</span>
          <strong>{isUnlimited ? billingCopy.unlimited : settlementPending ? accountCopy.settling : formatRemainingPercentage(periodPercent, billingCopy.unlimited)}</strong>
        </div>
        {!isUnlimited && !settlementPending && <progress max="100" value={Math.max(0, Math.min(100, periodPercent || 0))} aria-label={accountCopy.periodUsageAria} />}
      </div>
      {!isUnlimited && hasTopup && (
        <div className="my-usage-row">
          <div className="my-stat-head"><span>{accountCopy.extraUsage}</span><strong>{settlementPending ? accountCopy.settling : formatRemainingPercentage(extraPercent, billingCopy.unlimited)}</strong></div>
          {!settlementPending && <progress max="100" value={Math.max(0, Math.min(100, extraPercent as number))} aria-label={accountCopy.extraUsageAria} />}
        </div>
      )}
      {(isUnlimited || hasTopup) && (
        <span className="my-card-note">{isUnlimited ? accountCopy.unlimitedNote : accountCopy.topupNote}</span>
      )}
    </div>
  );
}

type MyPageDetail = "studentProfile" | "usage" | "cloud" | "topups" | "stage" | "teacher" | "help" | "feedback" | "admin" | "delete";
// Settings views that other pages link to with a URL hash.
const LINKED_DETAILS: readonly MyPageDetail[] = ["feedback", "teacher", ...(STUDENT_PLAN_ENABLED ? ["studentProfile" as const] : [])];
const linkedDetail = (hash: string) => LINKED_DETAILS.find(id => hash === `#${id}`) || null;

function SettingsGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <section className="my-settings-group" aria-label={label}>
      {label && <h2 className="my-settings-group-title">{label}</h2>}
      <div className="my-link-list">{children}</div>
    </section>
  );
}

function SettingsRow({ icon: Icon, label, value, onClick }: { icon: LucideIcon; label: string; value?: string; onClick?: () => void }) {
  if (!onClick) return null;
  return (
    <button type="button" className="my-link-row" onClick={onClick}>
      <span className="my-link-icon"><Icon size={18} aria-hidden="true" /></span>
      <span className="my-link-copy"><strong>{label}</strong></span>
      {value && <span className="my-settings-value">{value}</span>}
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}

export default function MyPage({
  user,
  entitlement,
  orders = [],
  ordersLoading = false,
  ordersError = "",
  isAdmin = false,
  productMode,
  productModeSaving = false,
  productModeError = "",
  onProductModeChange,
  onRefreshOrders,
  onOpenSubscription,
  onOpenBackup,
  onOpenHistory,
  onOpenReport,
  onOpenMemory,
  cloudBackup = {},
  onOpenAdmin,
  onSignOut,
  view = "mine",
}: {
  /** "mine": account, plan and study records; "settings": everything configurable (the gear on My). */
  view?: "mine" | "settings";
  user: { id?: string; email?: string };
  entitlement?: EntitlementRecord | null;
  orders?: OrderRecord[];
  ordersLoading?: boolean;
  ordersError?: string;
  isAdmin?: boolean;
  productMode?: unknown;
  productModeSaving?: boolean;
  productModeError?: string;
  onProductModeChange?: (allFree: boolean) => void;
  onRefreshOrders?: () => void;
  onOpenSubscription?: () => void;
  onOpenBackup?: () => void;
  onOpenHistory?: () => void;
  onOpenReport?: () => void;
  onOpenMemory?: () => void;
  cloudBackup?: CloudBackupSummary;
  onOpenAdmin?: () => void;
  onSignOut?: () => Promise<void> | void;
}) {
  const [showAllTopups, setShowAllTopups] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  // Help and gift links open a settings view directly (/settings#feedback); older /account# links are forwarded.
  const [detail, setDetail] = useState<MyPageDetail | null>(() => view === "settings" ? linkedDetail(location.hash) : null);
  useEffect(() => {
    const linked = linkedDetail(location.hash);
    if (linked && view === "mine") navigate(`${pathForTab("settings")}${location.search}${location.hash}`, { replace: true });
    else if (linked) setDetail(linked);
  }, [location.key, location.hash, view]);
  const teacherProfile = useTeacherProfile(user?.id || "");
  const roster = useRoster(user?.id || "");
  const [signingOut, setSigningOut] = useState(false);
  const allFreeMode = isAllFreeProductMode(productMode);
  const pendingAdvance = entitlement?.pendingAdvance;
  const topupOrders = orders.filter((order) => order.paymentKind === "topup");
  const visibleTopupOrders = showAllTopups ? topupOrders : topupOrders.slice(0, 3);
  const cloudStatus = cloudBackup.status;
  const cloudCounts = cloudStatus?.counts || {};
  const cloudTotal = cloudStatus ? Number(cloudStatus.total || 0) : null;

  const handleSignOut = async () => {
    if (signingOut || !onSignOut) return;
    if (!window.confirm(accountCopy.signOutConfirm)) return;
    setSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setSigningOut(false);
    }
  };

  const planLabel = allFreeMode ? accountCopy.allFreeTitle : planSummary(entitlement);
  const paidPlan = !allFreeMode && (entitlement?.effectivePlanKey || entitlement?.planKey) !== "free";
  const cloudValue = cloudStatus
    ? accountCopy.cloudCount(Math.max(0, cloudTotal || 0))
    : cloudBackup.statusLoading ? accountCopy.loading : accountCopy.notSynced;
  const email = user?.email || "—";

  if (detail) {
    return (
      <div className="my-page my-settings-detail">
        <button type="button" className="my-settings-back" onClick={() => setDetail(null)}>
          <ChevronLeft size={18} aria-hidden="true" /> {view === "settings" ? accountCopy.settings : paperCopy.accountTitle}
        </button>
        {detail === "usage" && <section className="my-settings-panel">
          <h1>{accountCopy.usage}</h1>
          <p className="my-status-line">
            <Check size={15} />
            {allFreeMode ? accountCopy.allFreeStatus : pendingAdvance ? accountCopy.advanceStatus : paidPlan ? accountCopy.signedIn : accountCopy.freePlan}
          </p>
          {!allFreeMode && entitlement && Boolean(entitlement.periodEndsAt) && (
            <p className="my-card-note">
              {entitlement.periodStartedAt
                ? accountCopy.periodRange(formatDate(entitlement.periodStartedAt), formatDate(entitlement.periodEndsAt))
                : accountCopy.periodUntil(formatDate(entitlement.periodEndsAt))}
            </p>
          )}
          {/* 2026-10-23：免费账号也显示剩余使用额度百分比（只显示百分比，不显示点数）。 */}
          {!allFreeMode && entitlement && <QuotaCard entitlement={entitlement} />}
        </section>}
        {detail === "cloud" && <section className="my-settings-panel">
          <h1>{accountCopy.cloudKicker}</h1>
          <p className={`my-status-line${cloudBackup.entitled ? "" : " is-inactive"}`}>
            {cloudBackup.entitled ? <Check size={15} /> : <CloudOff size={15} />}
            {cloudBackup.entitled
              ? accountCopy.cloudCounts(cloudCounts.mistake || 0, cloudCounts.flashcard || 0)
              : cloudBackup.expired ? paperUiCopy.accountExpired : accountCopy.needsPaid}
          </p>
          <p className="my-card-note">{accountCopy.lastSync(formatCloudSyncTime(cloudStatus?.lastSyncAt))}</p>
          <ConversationSyncStatus />
          <button type="button" className="my-action-button" onClick={onOpenBackup}>
            <HardDrive size={15} /> {accountCopy.backupRestore}
          </button>
        </section>}
        {detail === "topups" && !allFreeMode && <section className="my-section">
          <div className="my-section-heading">
            <h1>{accountCopy.topupsTitle}</h1>
            <button type="button" className="my-icon-button" onClick={onRefreshOrders} disabled={ordersLoading}>
              <RefreshCw size={15} className={ordersLoading ? "my-spin" : ""} /> {accountCopy.refresh}
            </button>
          </div>
          {ordersError && <p className="my-error" role="alert">{ordersError}</p>}
          {ordersLoading && orders.length === 0 ? (
            <div className="my-history-empty"><RefreshCw size={17} className="my-spin" /> {accountCopy.topupsLoading}</div>
          ) : topupOrders.length === 0 ? (
            <div className="my-history-empty">{accountCopy.topupsEmpty}</div>
          ) : (
            <div className="my-history-list">
              {visibleTopupOrders.map((order) => (
                <article className="my-history-row" key={order.orderId}>
                  <div className="my-history-main">
                    <strong>{paymentTitle(order)}</strong>
                    <span>{accountCopy.orderLine(formatDate(order.createdAt, true), order.orderId)}</span>
                  </div>
                  <div className="my-history-side">
                    <strong>{formatPaymentAmount(order.amountCents, order.currency)}</strong>
                    <span className={`my-order-status ${order.status}`}>{STATUS_LABEL[order.status] || order.status}</span>
                  </div>
                </article>
              ))}
            </div>
          )}
          {topupOrders.length > 3 && (
            <button type="button" className="my-history-toggle" onClick={() => setShowAllTopups((current) => !current)}>
              {showAllTopups ? accountCopy.collapseTopups : accountCopy.showAllTopups(topupOrders.length)}
            </button>
          )}
          <p className="my-footnote">{accountCopy.topupsFootnote}</p>
        </section>}
        {detail === "studentProfile" && STUDENT_PLAN_ENABLED && <Suspense fallback={null}><StudentProfilePage key={user?.id} /></Suspense>}
        {detail === "stage" && <section className="my-settings-panel">
          <h1>{paperCopy.stageTitle}</h1>
          <Suspense fallback={null}><LearningStageSettings key={`learning-stage-${user?.id || "anonymous"}`} /></Suspense>
        </section>}
        {detail === "teacher" && user?.id && <>
          <TeacherProfileEditor key={`teacher-profile-${user.id}`} profile={teacherProfile} onSave={profile => saveTeacherProfile(String(user.id), profile)} />
          {/* The teacher's memory is the learning memory now (memory page); only notes from before still show here, to delete. */}
          {Boolean(roster.teacherMemory?.length) && <TeammateMemoryView memory={roster.teacherMemory || []}
            onForget={index => saveRoster(String(user.id), forgetRosterMemory(readRoster(String(user.id)), "teacher", index))} />}
        </>}
        {detail === "help" && <HelpAccountActions />}
        {detail === "feedback" && <FeedbackPanel key={`feedback-${user.id || "anonymous"}`} />}
        {detail === "admin" && isAdmin && (
          <AdminZone
            userId={user.id}
            allFreeMode={allFreeMode}
            productModeSaving={productModeSaving}
            productModeError={productModeError}
            onProductModeChange={onProductModeChange}
            onOpenAdmin={onOpenAdmin}
          />
        )}
        {detail === "delete" && <AccountDeletionSection isAdmin={isAdmin} onExport={onOpenBackup} />}
      </div>
    );
  }

  const signOut = (
    <button type="button" className="my-link-row my-settings-signout" onClick={handleSignOut} disabled={signingOut}>
      <span className="my-link-icon">{signingOut ? <RefreshCw size={18} className="my-spin" /> : <LogOut size={18} aria-hidden="true" />}</span>
      <span className="my-link-copy"><strong>{accountCopy.signOut}</strong></span>
    </button>
  );

  if (view === "settings") return (
    <div className="my-page my-settings">
      <button type="button" className="my-settings-back" onClick={() => navigate(pathForTab("mine"))}>
        <ChevronLeft size={18} aria-hidden="true" /> {paperCopy.accountTitle}
      </button>
      <h1 className="my-settings-title">{accountCopy.settings}</h1>

      <SettingsGroup label={accountCopy.groupGeneral}>
        <div className="my-link-row my-settings-static">
          <span className="my-link-icon"><Languages size={18} aria-hidden="true" /></span>
          <span className="my-link-copy"><strong>{languageCopy.label}</strong></span>
          <LanguageSwitch />
        </div>
        {STUDENT_PLAN_ENABLED && <SettingsRow icon={GraduationCap} label={studentPlanCopy.title} onClick={() => setDetail("studentProfile")} />}
        <SettingsRow icon={GraduationCap} label={paperCopy.stageTitle} onClick={() => setDetail("stage")} />
        <SettingsRow icon={Users} label={botProfilesCopy.teacher} value={teacherProfile.name} onClick={() => setDetail("teacher")} />
      </SettingsGroup>

      <SettingsGroup label={appearanceCopy.group}>
        <AppearanceSettings />
      </SettingsGroup>

      <SettingsGroup label={accountCopy.groupData}>
        <SettingsRow icon={Gauge} label={accountCopy.usage} onClick={() => setDetail("usage")} />
        {!allFreeMode && <SettingsRow icon={Receipt} label={accountCopy.topupsTitle} onClick={() => setDetail("topups")} />}
        <SettingsRow icon={Cloud} label={accountCopy.cloudKicker} value={cloudValue} onClick={() => setDetail("cloud")} />
        <SettingsRow icon={HardDrive} label={accountCopy.importExport} onClick={onOpenBackup} />
      </SettingsGroup>

      <SettingsGroup label={accountCopy.groupSupport}>
        {HELP_CENTER_ENABLED && <SettingsRow icon={LifeBuoy} label={accountCopy.help} onClick={() => setDetail("help")} />}
        <SettingsRow icon={MessageSquare} label={accountCopy.feedback} onClick={() => setDetail("feedback")} />
        {isAdmin && <SettingsRow icon={ShieldCheck} label={accountCopy.admin} onClick={() => setDetail("admin")} />}
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow icon={Trash2} label={accountCopy.deleteAccount} onClick={() => setDetail("delete")} />
      </SettingsGroup>
    </div>
  );

  return (
    <div className="my-page my-settings">
      <div className="my-settings-titlebar">
        <h1 className="my-settings-title">{paperCopy.accountTitle}</h1>
        <button type="button" className="msc-btn msc-btn-ghost my-settings-gear" aria-label={accountCopy.openSettings} title={accountCopy.settings}
          onClick={() => navigate(pathForTab("settings"))}><Settings size={20} aria-hidden="true" /></button>
      </div>

      {!allFreeMode && pendingAdvance && (
        <section className="my-advance-card" aria-live="polite">
          <div className="my-advance-icon"><Clock3 size={18} /></div>
          <div>
            <strong>{accountCopy.advanceTitle(String(pendingAdvance.planLabel || ""))}</strong>
            <p>{accountCopy.advanceBody}</p>
          </div>
        </section>
      )}

      <section className="my-settings-group my-settings-profile" aria-label={accountCopy.emailKicker}>
        <span className="my-settings-avatar" aria-hidden="true">{(email[0] || "?").toUpperCase()}</span>
        <span className="my-settings-profile-copy">
          <strong className="my-account-email">{email}</strong>
          <span>{planLabel}</span>
        </span>
      </section>

      {!allFreeMode && <SettingsGroup label={accountCopy.groupAccount}>
        <SettingsRow icon={CreditCard} label={accountCopy.manageSubscription} value={planLabel} onClick={onOpenSubscription} />
      </SettingsGroup>}

      <SettingsGroup label={accountCopy.groupStudy}>
        <SettingsRow icon={History} label={accountCopy.studyHistory} onClick={onOpenHistory} />
        <SettingsRow icon={BarChart3} label={accountCopy.studyReport} onClick={onOpenReport} />
        <MemoryEntryRow onOpen={onOpenMemory} />
      </SettingsGroup>

      {NOTION_MCP_ENABLED && <NotionConnectionCard />}

      <MaxGiftSection />

      <SettingsGroup>
        <SettingsRow icon={Settings} label={accountCopy.settings} onClick={() => navigate(pathForTab("settings"))} />
        {signOut}
      </SettingsGroup>
    </div>
  );
}
