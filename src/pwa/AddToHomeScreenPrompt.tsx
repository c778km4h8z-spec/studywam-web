import Presence, { MotionLayer } from "../ui/Presence.tsx";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { Check, Download, MoreVertical, PlusSquare, Share2, Smartphone, X, type LucideIcon } from "lucide-react";
import { useAuth } from "../auth/AuthContext.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import { pwaCopy } from "../copy/pwa.ts";

const DISMISSED_STORAGE_KEY = "studywam-add-to-home-dismissed";

type InstallPlatform = "ios-safari" | "ios-other" | "android" | "unsupported";

function readDismissedState(): boolean {
  try {
    return localStorage.getItem(DISMISSED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  const displayModeStandalone =
    typeof window.matchMedia === "function"
    && window.matchMedia("(display-mode: standalone)").matches;
  // navigator.standalone 是 iOS Safari 的非标准属性，标准 DOM 类型里没有。
  const iosStandalone = typeof navigator !== "undefined"
    && (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return Boolean(displayModeStandalone || iosStandalone);
}

export function detectInstallPlatform(): InstallPlatform {
  if (typeof navigator === "undefined") return "unsupported";

  const userAgent = navigator.userAgent || "";
  const isIOS =
    /iPad|iPhone|iPod/i.test(userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (isIOS) {
    const isSafari =
      /Safari/i.test(userAgent)
      && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA/i.test(userAgent);
    return isSafari ? "ios-safari" : "ios-other";
  }

  if (/Android/i.test(userAgent) && !/;\s*wv\)|\bwv\b/i.test(userAgent)) {
    return "android";
  }

  return "unsupported";
}

// beforeinstallprompt 的 prompt()/userChoice 不在标准 DOM 类型里，按用到的部分声明。
interface BeforeInstallPromptEventLike extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

function InstallStep({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <li className="pwa-install-guide__step">
      <span className="pwa-install-guide__step-icon" aria-hidden="true">
        <Icon size={17} strokeWidth={2.1} />
      </span>
      <span>{children}</span>
    </li>
  );
}

function ManualInstallGuide({ platform, onClose, dialogRef }: {
  platform: InstallPlatform;
  onClose: () => void;
  dialogRef: Ref<HTMLDivElement>;
}) {
  const isIOS = platform === "ios-safari" || platform === "ios-other";
  const isSafari = platform === "ios-safari";
  return (
    <div
      id="pwa-install-guide"
      className="pwa-install-guide"
      role="dialog"
      aria-modal="true"
      aria-label={isIOS ? pwaCopy.iosSteps : pwaCopy.androidSteps}
      ref={dialogRef}
      tabIndex={-1}
    >
      <div className="pwa-install-guide__header">
        <div>
          <p className="pwa-install-guide__eyebrow">{isIOS ? (isSafari ? "iOS Safari" : pwaCopy.iosBrowser) : pwaCopy.androidBrowser}</p>
          <h2>{isIOS ? pwaCopy.addToHome : pwaCopy.install}</h2>
        </div>
        <button
          type="button"
          className="pwa-install-guide__close"
          onClick={onClose}
          aria-label={pwaCopy.closeGuide}
        >
          <X size={17} aria-hidden="true" />
        </button>
      </div>
      <ol className="pwa-install-guide__steps">
        {isIOS ? (
          <>
            <InstallStep icon={Share2}>
              {isSafari
                ? pwaCopy.iosSafariShare
                : pwaCopy.iosOtherShare}
            </InstallStep>
            <InstallStep icon={Download}>{pwaCopy.iosFind}</InstallStep>
            <InstallStep icon={PlusSquare}>{pwaCopy.iosAdd}</InstallStep>
          </>
        ) : (
          <>
            <InstallStep icon={MoreVertical}>{pwaCopy.androidMenu}</InstallStep>
            <InstallStep icon={PlusSquare}>{pwaCopy.androidChoose}</InstallStep>
            <InstallStep icon={Check}>{pwaCopy.androidConfirm}</InstallStep>
          </>
        )}
      </ol>
    </div>
  );
}

interface AddToHomeScreenPromptProps {
  hasStudySession?: unknown;
  theme?: string;
}

export default function AddToHomeScreenPrompt({ hasStudySession, theme }: AddToHomeScreenPromptProps) {
  const { user } = useAuth();
  const platform = detectInstallPlatform();
  const [dismissed, setDismissed] = useState(readDismissedState);
  const [standalone, setStandalone] = useState(isStandaloneMode);
  const [installCompleted, setInstallCompleted] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [hasInstallPrompt, setHasInstallPrompt] = useState(false);
  const deferredPromptRef = useRef<BeforeInstallPromptEventLike | null>(null);
  const guideRef = useModalFocus<HTMLDivElement>(showGuide && !hasInstallPrompt, () => setShowGuide(false));

  useEffect(() => {
    const handleBeforeInstallPrompt = (event: Event) => {
      if (detectInstallPlatform() !== "android") return;
      event.preventDefault();
      deferredPromptRef.current = event as BeforeInstallPromptEventLike;
      setHasInstallPrompt(true);
    };
    const handleAppInstalled = () => {
      deferredPromptRef.current = null;
      setHasInstallPrompt(false);
      setInstallCompleted(true);
      setShowGuide(false);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  useEffect(() => {
    const updateStandaloneState = () => setStandalone(isStandaloneMode());
    const mediaQuery = typeof window.matchMedia === "function"
      ? window.matchMedia("(display-mode: standalone)")
      : null;

    document.addEventListener("visibilitychange", updateStandaloneState);
    window.addEventListener("pageshow", updateStandaloneState);
    window.addEventListener("resize", updateStandaloneState);
    mediaQuery?.addEventListener?.("change", updateStandaloneState);
    mediaQuery?.addListener?.(updateStandaloneState);
    return () => {
      document.removeEventListener("visibilitychange", updateStandaloneState);
      window.removeEventListener("pageshow", updateStandaloneState);
      window.removeEventListener("resize", updateStandaloneState);
      mediaQuery?.removeEventListener?.("change", updateStandaloneState);
      mediaQuery?.removeListener?.(updateStandaloneState);
    };
  }, []);

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISSED_STORAGE_KEY, "1");
    } catch {
      // 即使浏览器拒绝写入，本次页面也立即隐藏提示。
    }
    setDismissed(true);
    setShowGuide(false);
  };

  const openInstallGuide = async () => {
    const deferredPrompt = deferredPromptRef.current;
    if (platform === "android" && deferredPrompt) {
      setInstalling(true);
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        deferredPromptRef.current = null;
        setHasInstallPrompt(false);
        if (choice?.outcome === "accepted") {
          setInstallCompleted(true);
          setShowGuide(false);
        }
      } catch {
        // 浏览器拒绝或中断原生安装时，保留横幅，下一次点击可看手动步骤。
        deferredPromptRef.current = null;
        setHasInstallPrompt(false);
        setShowGuide(true);
      } finally {
        setInstalling(false);
      }
      return;
    }
    setShowGuide(true);
  };

  const canRender =
    Boolean(user)
    && Boolean(hasStudySession)
    && !dismissed
    && !standalone
    && !installCompleted
    && (platform === "ios-safari" || platform === "ios-other" || platform === "android");

  return (
    <>
      <Presence>{canRender && <MotionLayer role="region" className="pwa-install-prompt" aria-label={pwaCopy.addToHome}>
        <div className="pwa-install-banner" role="status" aria-live="polite">
          <span className="pwa-install-banner__icon" aria-hidden="true">
            <Smartphone size={18} strokeWidth={2.1} />
          </span>
          <p className="pwa-install-banner__message">{pwaCopy.bannerMessage}</p>
          <button
            type="button"
            className="pwa-install-banner__action"
            onClick={openInstallGuide}
            disabled={installing}
            aria-busy={installing}
            aria-expanded={showGuide}
            aria-controls="pwa-install-guide"
          >
            {installing ? pwaCopy.opening : pwaCopy.howTo}
          </button>
          <button
            type="button"
            className="pwa-install-banner__close"
            onClick={dismiss}
            aria-label={pwaCopy.closeBanner}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </div>
      </MotionLayer>}</Presence>
      <Presence>{canRender && showGuide && !hasInstallPrompt && typeof document !== "undefined" && createPortal(
        <MotionLayer className="pwa-install-guide-layer" data-theme={theme || "night"}>
          <button
            type="button"
            className="pwa-install-guide-backdrop"
            onClick={() => setShowGuide(false)}
            aria-label={pwaCopy.closeGuide}
          />
          <ManualInstallGuide platform={platform} onClose={() => setShowGuide(false)} dialogRef={guideRef} />
        </MotionLayer>,
        document.body
      )}</Presence>
    </>
  );
}
