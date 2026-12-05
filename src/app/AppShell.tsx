import { workspaceLayout, workspaceKeyboardWidth, WORKSPACE_SIDEBAR_MIN } from "./workspaceLayout.ts";
import Presence, { MotionLayer } from "../ui/Presence.tsx";
import { transitionPage } from "../ui/pageTransition.ts";
import { primaryNavOptions } from "../teammates/paneHistory.ts";
import { HeaderSlotProvider, HeaderSlotTarget, useHeaderSlotState } from "./headerSlot.tsx";
import WordmarkLogo from "../ui/WordmarkLogo.tsx";
import PencilDefs from "../ui/PencilDefs.tsx";
import Squiggle from "../ui/Squiggle.tsx";
import { useCallback, useEffect, useRef, useState } from "react";
import ActionMenu from "../ui/ActionMenu.tsx";
import { HomeCreateRegistryProvider, NewTopicProvider, type HomeCreate } from "./homeCreate.tsx";
import MobileDrawer from "./MobileDrawer.tsx";
import HandIcon from "../ui/HandIcon.tsx";
import type { CSSProperties, LegacyRef, ReactNode, RefObject } from "react";
import { ArrowLeft, Clock3, LockKeyhole, Loader2, X } from "lucide-react";
import TabIcon from "../ui/TabIcon.tsx";
import {
  PRIMARY_NAV_ITEMS,
  primaryTabForRoute,
  routeDefinitionForTab,
} from "./routeConfig.ts";
import type { AppTab, RouteDefinition } from "./routeConfig.ts";
import { shellCopy } from "../copy/shell.ts";
import RecentHistory from "./RecentHistory.tsx";
import { Link } from "react-router-dom";
import { HELP_CENTER_ENABLED } from "../help/helpFeature.ts";
import { helpCopy } from "../copy/help.ts";
import "../help/help.css";
// Navigation must be usable before the lazy home page resolves.
import "../home/home.css";
import type { StoredHistorySession } from "../history/runtimeTypes.ts";
import { RootShellMarker } from "./rootFlags.ts";

// 导航项上挂的角标只取这三个计数；三项都允许缺失（undefined 时当 0 处理，
// 消费端只用 badge > 0 判断，运行结果一致）。
interface BadgeCounts {
  dueCount?: number;
  dueCardCount?: number;
  reviewDueCount?: number;
}

function badgeFor(item: RouteDefinition, counts: BadgeCounts): number {
  if (item.badge === "wrongBook") return counts.dueCount || 0;
  if (item.badge === "flashcards") return counts.dueCardCount || 0;
  if (item.badge === "review") return counts.reviewDueCount || 0;
  return 0;
}

interface NavShellProps {
  tab: unknown;
  entitlement?: boolean;
  onTabChange: (tab: AppTab) => void;
  hasFeature: (feature: string) => boolean;
  notebookStudyPreview?: boolean;
  dueCount?: number;
  dueCardCount?: number;
  reviewDueCount?: number;
  historySessions?: StoredHistorySession[];
  currentSessionId?: string;
  onContinueHistorySession?: (session: StoredHistorySession) => void;
}

export function PrimaryNavigation({tab,entitlement,onTabChange,hasFeature,dueCount,dueCardCount,reviewDueCount,notebookStudyPreview=false,variant="sidebar"}:NavShellProps & {variant?:"sidebar"|"drawer"}) {
  const primaryTab = primaryTabForRoute(tab);
  return (
    <>
      <nav className={`msc-sidebar-nav is-${variant}`}>
        {PRIMARY_NAV_ITEMS.map((item) => {
          const active = item.tab === primaryTab;
          const locked = Boolean(item.feature && !hasFeature(item.feature) && !(item.tab === "notebooks" && notebookStudyPreview));
          const badge = badgeFor(item, { dueCount, dueCardCount, reviewDueCount });
          return (
            <button
              key={item.tab}
              type="button"
              className={`msc-sidebar-item${active ? " active" : ""}`}
              aria-current={active ? "page" : undefined}
              aria-disabled={locked || undefined}
              disabled={!entitlement && !locked}
              onClick={() => onTabChange(item.tab)}
            >
              {item.icon && <TabIcon name={item.icon} />}
              <span className="msc-sidebar-label">{item.title}{active && <Squiggle width={item.title.length * 19 + 8} strokeWidth={1.9} />}</span>
              {locked && <LockKeyhole className="msc-sidebar-lock" size={13} aria-hidden="true" />}
              <span className="msc-sidebar-badge-slot" aria-hidden={badge <= 0 || locked}>
                {badge > 0 && !locked ? <span className="msc-sidebar-badge">{badge}</span> : null}
              </span>
            </button>
          );
        })}
      </nav>
      {HELP_CENTER_ENABLED && <Link className="help-sidebar-link" to="/help" aria-current={tab === "help" ? "page" : undefined}
        onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onTabChange("help");
        }}>{helpCopy.title}</Link>}
    </>
  );
}

export function DesktopSidebar({
  tab,
  entitlement,
  onTabChange,
  hasFeature,
  notebookStudyPreview,
  dueCount,
  dueCardCount,
  reviewDueCount,
  historySessions = [], currentSessionId, onContinueHistorySession,
}: NavShellProps) {
  return (
    <aside id="msc-workspace-navigation" className="msc-desktop-sidebar" aria-label={shellCopy.navLabel}>
      <div className="msc-sidebar-brand">
        <WordmarkLogo />
      </div>
      <PrimaryNavigation {...{tab,entitlement,onTabChange,hasFeature,dueCount,dueCardCount,reviewDueCount,notebookStudyPreview}}/>
      <RecentHistory sessions={historySessions} currentId={currentSessionId} onOpen={session=>onContinueHistorySession?.(session)} onOpenAll={()=>onTabChange("history")}/>
    </aside>
  );
}

export function AccountSubpageBackBar({ onBack }: { onBack: () => void }) {
  return (
    <nav className="msc-subpage-backbar" aria-label={shellCopy.subpageNav}>
      <button
        type="button"
        className="msc-btn msc-btn-ghost msc-btn-sm"
        onClick={onBack}
        aria-label={shellCopy.backToMine}
      >
        <ArrowLeft size={15} aria-hidden="true" />
        <span>{shellCopy.mine}</span>
      </button>
    </nav>
  );
}

// 上层只保证 alert 非空时带 threshold；阈值文案的分档在这里。
interface QuotaAlert {
  threshold: number;
}

export function QuotaAlertBanner({ alert, onDismiss }: { alert?: QuotaAlert | null; onDismiss: () => void }) {
  if (!alert) return null;
  const message = alert.threshold >= 95
    ? shellCopy.quotaNearLimit
    : shellCopy.quotaUsed(alert.threshold);
  return (
    <div className="msc-quota-alert" role="status" aria-live="polite">
      <div>
        <strong>{shellCopy.quotaTitle}</strong>
        <span>{message}</span>
      </div>
      <button type="button" onClick={onDismiss} aria-label={shellCopy.closeQuota} title={shellCopy.close}>
        <X size={15} />
      </button>
    </div>
  );
}

// 预支横幅只区分"有／无"，具体预支内容在「我的」里展示。
export function AdvanceQuotaBanner({ pendingAdvance, onOpenMine }: { pendingAdvance?: unknown; onOpenMine: () => void }) {
  if (!pendingAdvance) return null;
  return (
    <div className="msc-advance-banner" role="status" aria-live="polite">
      <span>
        <Clock3 size={15} aria-hidden="true" />
        {shellCopy.advanceBanner}
      </span>
      <button type="button" onClick={onOpenMine}>{shellCopy.openMine}</button>
    </div>
  );
}

export function EntitlementLoading({ error, onRetry }: { error?: string; onRetry: () => void }) {
  return (
    <div className="msc-entitlement-loading" role="status" aria-live="polite" aria-busy={!error}>
      <div className="msc-entitlement-skeleton" aria-hidden="true">
        <span className="msc-skeleton-line wide" />
        <span className="msc-skeleton-line" />
        <span className="msc-skeleton-block" />
      </div>
      <div className="msc-entitlement-loading-center">
        {!error && <Loader2 className="payment-spin" size={24} aria-hidden="true" />}
        <strong>{error ? shellCopy.syncFailed : shellCopy.syncing}</strong>
        <span>{error || shellCopy.loading}</span>
        {error && (
          <button type="button" className="msc-btn msc-btn-primary msc-btn-sm" onClick={onRetry}>
            {shellCopy.resync}
          </button>
        )}
      </div>
    </div>
  );
}

export function RouteGateLoading({ message = shellCopy.checkingAccess }: { message?: string }) {
  return (
    <div className="msc-app paper-desk">
      <RootShellMarker shell="msc-app" />
      <main className="msc-page">
        <div className="msc-empty" role="status" aria-live="polite">
          {message}
        </div>
      </main>
    </div>
  );
}

// 中断确认挂的是 section；useModalFocus 返回 RefObject<HTMLElement | null>。
interface StopConfirmAction {
  onConfirm?: () => void;
}

interface AppShellOverlaysProps {
  stopConfirmAction?: StopConfirmAction | null;
  stopConfirmDialogRef?: RefObject<HTMLElement | null>;
  onDismissStopConfirm: () => void;
}

function AppShellOverlays({
  stopConfirmAction,
  stopConfirmDialogRef,
  onDismissStopConfirm,
}: AppShellOverlaysProps) {
  return (
    <>
      <Presence>{stopConfirmAction && (
        <MotionLayer className="msc-confirm-layer">
          <button
            type="button"
            className="msc-confirm-backdrop"
            aria-label={shellCopy.cancel}
            onClick={onDismissStopConfirm}
          />
          <section
            ref={stopConfirmDialogRef as LegacyRef<HTMLElement>}
            className="msc-confirm-dialog"
            role="alertdialog"
            aria-modal="true"
            aria-label={shellCopy.stopDialog}
            tabIndex={-1}
          >
            <p className="msc-confirm-title">{shellCopy.stopTitle}</p>
            <p className="msc-confirm-message">{shellCopy.stopMessage}</p>
            <div className="msc-confirm-actions">
              <button type="button" className="msc-btn msc-btn-ghost" onClick={onDismissStopConfirm}>
                {shellCopy.cancel}
              </button>
              <button
                type="button"
                className="msc-btn msc-btn-primary"
                onClick={() => {
                  const action = stopConfirmAction;
                  onDismissStopConfirm();
                  action?.onConfirm?.();
                }}
              >
                {shellCopy.stopConfirm}
              </button>
            </div>
          </section>
        </MotionLayer>
      )}</Presence>
    </>
  );
}

export default function AppShell({
  tab,
  theme,
  entitlementSyncing,
  entitlement,
  onTabChange,
  hasFeature,
  dueCount,
  notebookStudyPreview,
  dueCardCount,
  reviewDueCount,
  headerControls,
  pageRef,
  pageClassName,
  children,
  stopConfirmAction,
  stopConfirmDialogRef,
  onDismissStopConfirm,
  historySessions = [], currentSessionId, onContinueHistorySession, onNewProblem, onSearchHistory,
}: {
  tab: unknown;
  theme: string;
  entitlementSyncing?: unknown;
  entitlement?: boolean;
  onTabChange: (tab: AppTab, options?: Record<string, unknown>) => void;
  hasFeature: (feature: string) => boolean;
  notebookStudyPreview?: boolean;
  dueCount?: number;
  dueCardCount?: number;
  reviewDueCount?: number;
  headerControls?: ReactNode;
  pageRef?: RefObject<HTMLElement | null>;
  pageClassName?: string;
  children?: ReactNode;
  stopConfirmAction?: StopConfirmAction | null;
  stopConfirmDialogRef?: RefObject<HTMLElement | null>;
  onDismissStopConfirm: () => void;
  historySessions?: StoredHistorySession[];
  currentSessionId?: string;
  onContinueHistorySession?: (session: StoredHistorySession) => void;
  onNewProblem?: () => void; onSearchHistory?: () => void;
}) {
  const homeWorkspace = tab === "solve";
  // Home's create menu (teammates list) and "new topic" (teacher "…" menu) both go through here; stable callbacks keep the pages from re-rendering.
  const [homeCreate, setHomeCreate] = useState<HomeCreate | null>(null);
  const newProblemRef = useRef(onNewProblem);
  newProblemRef.current = onNewProblem;
  const newTopic = useCallback(() => newProblemRef.current?.(), []);
  const createMenu = homeWorkspace && entitlement && homeCreate?.menuActive ? homeCreate : null;
  const { slot: headerSlot, setSlot: setHeaderSlot } = useHeaderSlotState();
  const [drawerOpen,setDrawerOpen]=useState(false);
  const [viewport, setViewport] = useState(() => typeof window === "undefined" ? 1280 : window.innerWidth);
  const [widths, setWidths] = useState({ home: 280, navigation: 240 });
  const layout = workspaceLayout(viewport, homeWorkspace ? widths.home : widths.navigation, homeWorkspace);
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  const [workspaceResizing, setWorkspaceResizing] = useState(false);
  const setWidth = (width: number) => setWidths(previous => ({ ...previous, [homeWorkspace ? "home" : "navigation"]: width }));
  useEffect(() => {
    const resize = () => {
      if (window.innerWidth < 1024 && document.activeElement?.classList.contains("msc-workspace-resize")) menuRef.current?.focus();
      setViewport(window.innerWidth);
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const menuRef=useRef<HTMLButtonElement>(null);
  const closeDrawer=()=>setDrawerOpen(false);
  useEffect(()=>{setDrawerOpen(false);},[tab]);
  useEffect(()=>{
    if(homeWorkspace)return;
    const media=window.matchMedia("(min-width: 1024px)");
    const resize=()=>{if(media.matches)setDrawerOpen(false);};
    resize();
    media.addEventListener("change",resize);return()=>media.removeEventListener("change",resize);
  },[homeWorkspace]);
  const openDrawer=()=>{
    const active=document.activeElement;
    if(active instanceof HTMLElement && active.matches("input,textarea,math-field,[contenteditable]"))active.blur();
    setDrawerOpen(true);
  };
  const route = routeDefinitionForTab(tab);
  // 这些页面正文里已有同名大标题；桌面顶栏没有控件时据此隐藏重复标题。
  const ownsHeading = Boolean(route && !["solve", "explain", "chat"].includes(route.tab));
  // Primary navigation always lands on the page's default view: the query is dropped and the entry is stamped, so a repeat click
  // on the current page still reaches it as a new location (see teammates/paneHistory.ts).
  const navigatePrimary = (next: AppTab) => {
    if (next === tab) onTabChange(next, primaryNavOptions());
    else transitionPage(() => onTabChange(next, primaryNavOptions()));
  };
  return (
    <div
      className="msc-app paper-desk"
      data-theme={theme}
      style={{ "--msc-workspace-sidebar-width": `${layout.width}px` } as CSSProperties}
      data-workspace-docked={layout.docked ? "true" : "false"}
      data-workspace-auxiliary={layout.auxiliary ? "true" : "false"}
      data-home-workspace={homeWorkspace ? "true" : "false"}
      data-workspace-resizing={workspaceResizing ? "true" : "false"}
      data-owns-heading={ownsHeading ? "true" : "false"}
      data-entitlement-syncing={entitlementSyncing ? "true" : "false"}
    >
      <RootShellMarker shell="msc-app" theme={theme} />
      <PencilDefs />
      {!homeWorkspace && <DesktopSidebar
        historySessions={historySessions}
        currentSessionId={currentSessionId}
        onContinueHistorySession={onContinueHistorySession}
        tab={tab}
        entitlement={entitlement}
        onTabChange={navigatePrimary}
        hasFeature={hasFeature}
        notebookStudyPreview={notebookStudyPreview}
        dueCount={dueCount}
        dueCardCount={dueCardCount}
        reviewDueCount={reviewDueCount}
      />}

      {layout.docked && <div className={`msc-workspace-resize${homeWorkspace ? " is-home" : ""}`} role="separator" tabIndex={0}
        aria-label={shellCopy.resizeSidebar} aria-orientation="vertical" aria-valuemin={WORKSPACE_SIDEBAR_MIN}
        aria-valuemax={layout.max} aria-valuenow={layout.width}
        aria-controls={homeWorkspace ? "msc-workspace-content" : "msc-workspace-navigation"}
        onKeyDown={event => { const width = workspaceKeyboardWidth(event.key, layout.width, layout.max, event.shiftKey);
          if (width !== null) { event.preventDefault(); setWidth(width); } }}
        onPointerDown={event => {
          if (event.button !== 0) return;
          if (event.pointerType === "pen") return;
          event.preventDefault(); event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          setWorkspaceResizing(true);
          drag.current = { pointer: event.pointerId, x: event.clientX, width: layout.width };
        }}
        onPointerMove={event => { const start = drag.current; if (start?.pointer === event.pointerId)
          setWidth(workspaceLayout(viewport, start.width + event.clientX - start.x, homeWorkspace).width); }}
        onPointerUp={event => { if (drag.current?.pointer === event.pointerId) { drag.current = null; setWorkspaceResizing(false); event.currentTarget.releasePointerCapture(event.pointerId); } }}
        onPointerCancel={() => { drag.current = null; setWorkspaceResizing(false); }}
        onLostPointerCapture={() => { drag.current = null; setWorkspaceResizing(false); }}
      />}
      <div className="msc-main-column">
        <header className="msc-header">
          <div className="msc-title-row">
            <button ref={menuRef} type="button" className="msc-mobile-menu" aria-label={shellCopy.openNav} aria-expanded={drawerOpen} aria-controls="studywam-navigation" aria-describedby={reviewDueCount && reviewDueCount>0?"msc-nav-review-count":undefined} onClick={openDrawer}>
              <svg width="26" height="22" viewBox="0 0 26 22" aria-hidden="true" className="paper-pencil-wave">
                <path d="M2.5 4.2 C9 3.6 16 4.6 23.5 3.9" fill="none" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round"/>
                <path d="M2.5 11.3 C8 10.7 14 11.6 21 11" fill="none" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round"/>
                <path d="M2.5 18.2 C6 17.7 10 18.5 13.5 18" fill="none" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round"/>
              </svg>
              {reviewDueCount && reviewDueCount>0?<><span className="msc-mobile-review-dot" aria-hidden="true"/><span id="msc-nav-review-count" className="msc-visually-hidden">{shellCopy.reviewDot(reviewDueCount)}</span></>:null}
            </button>
            {createMenu ? <ActionMenu align="start" triggerClassName="msc-mobile-new" triggerAriaLabel={shellCopy.createMenu} menuAriaLabel={shellCopy.createMenu} items={createMenu.items}
              trigger={<HandIcon name="plus" className="paper-pencil-wave" width={20} height={20}/>} />
              : <button type="button" className="msc-mobile-new" disabled={!entitlement} aria-label={shellCopy.newProblem} title={shellCopy.newProblem} onClick={onNewProblem}><HandIcon name="plus" className="paper-pencil-wave" width={20} height={20}/></button>}
            <h1 className="msc-title msc-mobile-brand">
              <WordmarkLogo />
            </h1>
            <h1 className="msc-desktop-page-title">{route?.title || "StudyWAM"}</h1>
            {/* Empty unless a page fills it (the home teacher on a phone puts its name and "…" here); hidden by CSS otherwise. */}
            <HeaderSlotTarget setSlot={setHeaderSlot} />
          </div>
          <div className="msc-header-controls">{headerControls}</div>
        </header>

        <main id="msc-workspace-content" ref={pageRef as LegacyRef<HTMLElement>} className={pageClassName}>
          <HeaderSlotProvider slot={headerSlot}><HomeCreateRegistryProvider value={setHomeCreate}><NewTopicProvider value={newTopic}>{children}</NewTopicProvider></HomeCreateRegistryProvider></HeaderSlotProvider>
        </main>
      </div>

      <Presence durationToken="--dur-slow">{drawerOpen && <MobileDrawer
        triggerRef={menuRef} onClose={closeDrawer} sessions={historySessions} currentId={currentSessionId}
        onOpen={session=>{closeDrawer();onContinueHistorySession?.(session);}}
        onSearch={()=>{closeDrawer();onSearchHistory?.();}}
        onNewProblem={()=>{closeDrawer();requestAnimationFrame(()=>onNewProblem?.());}}
      ><PrimaryNavigation variant="drawer" {...{tab,entitlement,hasFeature,dueCount,dueCardCount,reviewDueCount,notebookStudyPreview}} onTabChange={next=>{closeDrawer();navigatePrimary(next);}}/></MobileDrawer>}</Presence>

      <AppShellOverlays
        stopConfirmAction={stopConfirmAction}
        stopConfirmDialogRef={stopConfirmDialogRef}
        onDismissStopConfirm={onDismissStopConfirm}
      />
    </div>
  );
}
