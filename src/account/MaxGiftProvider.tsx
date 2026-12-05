import Presence, { MotionLayer } from "../ui/Presence.tsx";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAuth } from "../auth/AuthContext.tsx";
import { featureRequest } from "../community/request.ts";
import useModalFocus from "../ui/useModalFocus.ts";
import { intlLocale } from "../i18n/locale.ts";
import { maxGiftCopy as copy } from "../copy/maxGift.ts";
import { billingCopy } from "../copy/billing.ts";
import GiftSketch from "./GiftSketch.tsx";
import { Link, useLocation } from "react-router-dom";
import type { GiftStatus } from "../../shared/maxGiftStatus.ts";
import "./maxGift.css";

type GiftContextValue = { data: GiftStatus | null; busy: boolean; error: string; paid: boolean; claim: () => void; reload: () => void; close: () => void; openGift: () => void };
const GiftContext = createContext<GiftContextValue | null>(null);

export function MaxGiftProvider({ children, entitlement, enabled, onClaimed }: {
  children: ReactNode; entitlement: unknown; enabled: boolean; onClaimed: () => Promise<unknown>;
}) {
  const { user } = useAuth();
  return <MaxGiftAccount key={user?.id || "signed-out"} enabled={enabled} entitlement={entitlement} onClaimed={onClaimed}>{children}</MaxGiftAccount>;
}

function MaxGiftAccount({ children, entitlement, enabled, onClaimed }: {
  children: ReactNode; entitlement: unknown; enabled: boolean; onClaimed: () => Promise<unknown>;
}) {
  const { accessToken, refreshSession } = useAuth();
  const location = useLocation();
  const [data, setData] = useState<GiftStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  const dismissed = useRef(false);
  const submitting = useRef(false);
  const alive = useRef(true);
  const sequence = useRef(0);
  const controllers = useRef(new Set<AbortController>());
  useEffect(() => {
    alive.current = true;
    const pending = controllers.current;
    return () => { alive.current = false; pending.forEach(c => c.abort()); };
  }, []);
  const request = useCallback(async (action: "status" | "claim") => {
    if (!enabled || !accessToken || (action === "status" && submitting.current)) return;
    const seq = ++sequence.current;
    const controller = new AbortController(); controllers.current.add(controller);
    try {
      const result: GiftStatus = await featureRequest("max-gift", { action }, {
        accessToken, getSession: refreshSession, signal: controller.signal,
      });
      if (!alive.current || seq !== sequence.current) return;
      setData(result); setError("");
      if (result.status === "unavailable") setOpen(false);
      if (result.status === "eligible" && !dismissed.current) setOpen(true);
      if (action === "claim" && (result.status === "active" || result.status === "claimed")) {
        dismissed.current = true;
        setCelebrating(!window.matchMedia("(prefers-reduced-motion: reduce)").matches);
        // Claim is committed even if the separate entitlement refresh fails.
        try { await onClaimed(); } catch { if (alive.current) setError(copy.unavailable); }
      }
    } catch {
      if (alive.current && seq === sequence.current && !controller.signal.aborted) {
        setError(action === "claim" ? copy.failed : copy.unavailable);
      }
    } finally { controllers.current.delete(controller); }
  }, [accessToken, enabled, onClaimed, refreshSession]);
  // Keep callbacks fresh without turning unrelated navigation or entitlement
  // object changes into status requests.
  const latestRequest = useRef(request);
  latestRequest.current = request;
  const isAccount = location.pathname === "/mine" || location.pathname === "/account";
  const isOrder = location.pathname === "/subscription" && new URLSearchParams(location.search).has("order");
  const wasOrder = useRef(false);
  const wasAccount = useRef(false);
  const ready = enabled && Boolean(accessToken);
  // 领取门槛：套餐 + 额度是否用完。账号就绪时算第一次变化（打开应用就能弹出），
  // 之后只有跨过门槛（比如在做题页刚用完免费额度）才再查，不随普通切页或权益刷新查询。
  const gate = entitlement as { effectivePlanKey?: string; remaining?: number | null } | null;
  // 等权益读到之后再判断，免得打开应用时先按空权益查一次、读到后又查一次。
  const gateKey = ready && gate ? `${gate.effectivePlanKey || ""}:${gate.remaining === 0}` : "";
  const lastGate = useRef("");
  // 卸载时忘掉「已经查过」的记录：卸载会取消在途的查询，重新挂载后必须再查一次
  // （开发模式 StrictMode 的挂载演练、切换账号都会触发）。
  useEffect(() => () => { lastGate.current = ""; wasAccount.current = false; wasOrder.current = false; }, []);
  useEffect(() => {
    const returnedFromOrder = wasOrder.current && !isOrder;
    const enteredAccount = isAccount && !wasAccount.current;
    const gateChanged = gateKey !== lastGate.current;
    wasOrder.current = isOrder;
    wasAccount.current = isAccount;
    lastGate.current = gateKey;
    if (ready && (enteredAccount || returnedFromOrder || gateChanged)) void latestRequest.current("status");
  }, [gateKey, isAccount, isOrder, ready]);
  useEffect(() => {
    if (!celebrating) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const finish = () => setCelebrating(false);
    const changed = () => { if (media.matches) finish(); };
    // maxGift.css runs the celebration for 5.5 × --dur; read the token so cleanup never cuts it short.
    const dur = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--dur"));
    const timer = window.setTimeout(finish, Math.ceil((Number.isFinite(dur) && dur > 0 ? dur : 280) * 5.5) + 60);
    media.addEventListener("change", changed);
    changed();
    return () => { window.clearTimeout(timer); media.removeEventListener("change", changed); };
  }, [celebrating]);
  useEffect(() => {
    const focus = () => { void request("status"); };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [request]);
  const claim = async () => {
    if (submitting.current || data?.status === "busy") return;
    submitting.current = true; setBusy(true);
    try { await request("claim"); } finally {
      submitting.current = false; if (alive.current) setBusy(false);
    }
  };
  const close = () => { if (!submitting.current) { dismissed.current = true; setOpen(false); } };
  const modal = useModalFocus<HTMLDivElement>(enabled && open, close);
  // 「原套餐先停一停」只对正在付费的账号有意义；免费账号不必读这句。
  const planKey = (entitlement as { effectivePlanKey?: string } | null)?.effectivePlanKey;
  const paid = Boolean(planKey && planKey !== "free");
  const claimedNow = data?.status === "active" || data?.status === "claimed";
  return <GiftContext.Provider value={{ data: enabled ? data : null, busy, error, paid, claim, close, openGift: () => setOpen(true), reload: async () => {
    setBusy(true);
    try { await request("status"); } finally { if (alive.current) setBusy(false); }
  } }}>
    {children}
    <Presence>{enabled && open && createPortal(<MotionLayer className="max-gift-overlay" onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div ref={modal} className="max-gift-dialog" role="dialog" aria-modal="true" aria-label={celebrating ? copy.opening : claimedNow ? copy.claimedTitle : copy.title} tabIndex={-1}>
        <GiftSketch size={132} animated={celebrating} opened={claimedNow} />
        {celebrating ? <p role="status" className="max-gift-lead">{copy.opening}</p> : <MaxGiftSection modal />}
        <button type="button" className={claimedNow ? "msc-btn msc-btn-primary max-gift-done" : "max-gift-later"} disabled={busy || celebrating} onClick={close}>
          {celebrating ? copy.opening : claimedNow ? copy.start : copy.later}
        </button>
        {!claimedNow && <p className="max-gift-fine">{copy.laterNote}</p>}
      </div>
    </MotionLayer>, document.body)}</Presence>
  </GiftContext.Provider>;
}

function date(value: string) {
  // 只写日期：到期精确到分钟对用户没有帮助，只会让句子更长。
  return new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium" }).format(new Date(value));
}
export function MaxGiftSection({ modal = false }: { modal?: boolean }) {
  const context = useContext(GiftContext);
  if (!context) return null;
  const { data, busy, error, paid, claim, reload, close, openGift } = context;
  if (!modal && (!data || data.status === "ineligible" || data.status === "unavailable")) return null;
  const offer = data?.status === "eligible" || data?.status === "busy";
  const claimedNow = data?.status === "active" || data?.status === "claimed";
  // 弹窗里刚领完：换成一句庆祝，不再重复「我的」页面里的套餐排期。
  if (modal && claimedNow) {
    return <section className="max-gift-section is-modal">
      <h2>{copy.claimedTitle}</h2>
      {data?.endsAt && <p className="max-gift-lead">{copy.claimedBody(date(data.endsAt))}</p>}
      {error && <p role="alert">{error}</p>}
    </section>;
  }
  return <section id={modal ? undefined : "max-gift"} className={modal ? "max-gift-section is-modal" : "my-section max-gift-section"}>
    <h2>{!modal && <GiftSketch size={offer ? 72 : 36} opened={claimedNow} />}{data?.status === "active" ? copy.active : data?.status === "claimed" ? copy.claimed : copy.title}</h2>
    {offer && <>
      <p className="max-gift-lead">{copy.intro}</p>
      {paid && <p>{copy.paid}</p>}
      <p className="max-gift-fine">{copy.fine}</p>
    </>}
    {data?.endsAt && <p>{copy.ends(date(data.endsAt))}</p>}
    {data?.queued && data.queued.length > 0 && <><h3>{copy.queue}</h3><ul>{data.queued.map(item => <li key={item.startsAt}>{copy.period(billingCopy.plans[item.planKey] || item.planKey, date(item.startsAt), date(item.endsAt))}</li>)}</ul></>}
    {data?.status === "busy" && <div className="max-gift-blockers" role="status">
      <p>{copy.busy}</p>
      {data.blockers?.length ? <ul>{data.blockers.map(blocker => <li key={blocker.kind === "order" ? blocker.orderId : blocker.state}>
        <p>{blocker.kind === "order"
          ? blocker.state === "created" ? copy.orderCreated : blocker.state === "pending_review" ? copy.orderReview : copy.orderApproved
          : blocker.state === "reserved" ? copy.studyWaiting(blocker.count) : blocker.state === "provider_started" ? copy.studyRunning(blocker.count) : copy.studySettling(blocker.count)}</p>
        {blocker.kind === "study" && blocker.needsHelp && <p>{copy.studyStuck}</p>}
        <Link className="msc-btn msc-btn-ghost" onClick={close} to={blocker.kind === "order" ? `/subscription?order=${encodeURIComponent(blocker.orderId)}` : "/history"}>
          {blocker.kind === "order" ? copy.viewOrder : copy.viewStudy}
        </Link>
      </li>)}</ul> : <p>{copy.unknownBusy}</p>}
      <Link className="msc-btn msc-btn-ghost" onClick={close} to="/settings?help=max-gift#feedback">{copy.getHelp}</Link>
    </div>}
    {modal && data?.status === "ineligible" && <p>{copy.ineligible}</p>}
    {error && <p role="alert">{error}</p>}
    {(offer || error) && <div className="max-gift-actions">
      {offer && <button type="button" className="msc-btn msc-btn-primary" disabled={busy || (modal && data?.status === "busy")} onClick={modal ? claim : openGift}>{!modal ? copy.openGift : data?.status === "busy" ? copy.blockedClaim : busy ? copy.claiming : copy.claim}</button>}
      {(error || data?.status === "busy") && <button type="button" className="msc-btn msc-btn-ghost" disabled={busy} onClick={reload}>{copy.retry}</button>}
    </div>}
  </section>;
}
