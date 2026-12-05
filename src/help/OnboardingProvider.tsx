import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import Presence, { MotionLayer } from "../ui/Presence.tsx";
import { onboardingCopy as copy } from "../copy/onboarding.ts";
import HelpOnboardingDialog from "./OnboardingDialog.tsx";
import { readHelpOnboardingStatus, rememberHelpOnboardingStatus, type HelpOnboardingStatus } from "./OnboardingStorage.ts";
import "./onboarding.css";

type HelpOnboardingContextValue = {
  reopen: (trigger?: HTMLElement) => void;
  available: boolean;
  open: boolean;
  round: number;
  step: number;
  setStep: (step: number) => void;
  readNotice: string;
  notice: string;
  dismissNotice: () => void;
  close: (status: HelpOnboardingStatus) => void;
  returnFocus: MutableRefObject<HTMLElement | null>;
};
const HelpOnboardingContext = createContext<HelpOnboardingContextValue | null>(null);

function blockingSurfaces(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]'))
    .filter(element => !element.closest(".help-onboarding-layer")
      && !element.closest('[inert], [aria-hidden="true"], [hidden]')
      && window.getComputedStyle(element).display !== "none"
      && window.getComputedStyle(element).visibility !== "hidden");
}

export function useHelpOnboarding(): HelpOnboardingContextValue | null {
  return useContext(HelpOnboardingContext);
}

/** The application owns the default-off gate and only mounts this provider when enabled. */
export function HelpOnboardingProvider({ userId, children }: {
  userId: string | null | undefined; children: ReactNode;
}) {
  const account = userId?.trim() || "";
  return <HelpOnboardingAccount key={account} userId={account}>{children}</HelpOnboardingAccount>;
}

function HelpOnboardingAccount({ userId, children }: { userId: string; children: ReactNode }) {
  const [initial] = useState(() => readHelpOnboardingStatus(userId));
  const [open, setOpen] = useState(Boolean(userId) && !initial.status);
  const [round, setRound] = useState(0);
  const [step, setStep] = useState(0);
  const [notice, setNotice] = useState("");
  const [readIssue, setReadIssue] = useState(initial.issue);
  const returnFocus = useRef<HTMLElement | null>(null);
  const close = useCallback((status: HelpOnboardingStatus) => {
    const result = rememberHelpOnboardingStatus(userId, status);
    setNotice(result.issue ? copy.saveFailed : "");
    if (result.saved) setReadIssue(null);
    setOpen(false);
  }, [userId]);
  const reopen = useCallback((trigger?: HTMLElement) => {
    if (!userId) return;
    returnFocus.current = trigger || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setStep(0);
    setRound(value => value + 1);
    setNotice("");
    setOpen(true);
  }, [userId]);
  return <HelpOnboardingContext.Provider value={{ reopen, available: Boolean(userId), open, round, step, setStep, close, notice, returnFocus,
    dismissNotice: () => setNotice(""), readNotice: readIssue === "corrupt" ? copy.corrupt : readIssue ? copy.readFailed : "" }}>
    {children}
  </HelpOnboardingContext.Provider>;
}

/** Mount inside AppShell so the surface inherits the application's theme tokens. */
export function HelpOnboardingSurface() {
  const guide = useHelpOnboarding();
  const marker = useRef<HTMLSpanElement>(null);
  const wasShowing = useRef(false);
  const [canShow, setCanShow] = useState(false);
  const available = Boolean(guide?.available);
  const open = Boolean(guide?.open);
  useLayoutEffect(() => {
    if (open && canShow && guide && !guide.returnFocus.current) {
      // Keep the first trigger through interruptions by other modal surfaces.
      guide.returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
  }, [open, canShow, guide]);
  useLayoutEffect(() => {
    if (!available || !open) return;
    // Existing app features may portal dialogs to body instead of the app surface.
    const root = marker.current?.ownerDocument.body || document.body;
    const check = () => {
      setCanShow(blockingSurfaces(root).length === 0);
    };
    check();
    const observer = new window.MutationObserver(check);
    observer.observe(root, { childList: true, subtree: true, attributes: true,
      attributeFilter: ["inert", "aria-hidden", "hidden", "data-presence", "style", "class"] });
    return () => observer.disconnect();
  }, [available, open]);
  useEffect(() => {
    const showing = open && canShow;
    const handingOff = wasShowing.current && open && !canShow;
    wasShowing.current = showing;
    if (!handingOff) return;
    // Run after the guide's focus cleanup, so a late dialog keeps keyboard focus.
    const blocker = blockingSurfaces(document.body)[0];
    if (!blocker || blocker.contains(document.activeElement)) return;
    const focusable = blocker.matches("input") ? blocker : Array.from(blocker.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]',
    )).find(element => !element.closest('[inert], [hidden], [aria-hidden="true"]')
      && window.getComputedStyle(element).display !== "none"
      && window.getComputedStyle(element).visibility !== "hidden");
    (focusable || blocker).focus({ preventScroll: true });
  }, [open, canShow]);
  if (!guide?.available) return null;
  return <>
    <span ref={marker} hidden />
    <Presence durationToken="--dur">{guide.open && canShow && <HelpOnboardingDialog key={guide.round}
      step={guide.step} onStepChange={guide.setStep}
      onSkip={() => guide.close("skipped")} onFinish={() => guide.close("completed")} storageNotice={guide.readNotice} returnFocus={guide.returnFocus} />}</Presence>
    <Presence durationToken="--dur-fast">{guide.notice && !guide.open && <MotionLayer className="help-onboarding-notice" role="status">
      <p>{guide.notice}</p>
      <button type="button" className="msc-btn msc-btn-ghost" onClick={guide.dismissNotice} aria-label={copy.dismissNotice}>{copy.dismissIcon}</button>
    </MotionLayer>}</Presence>
  </>;
}
