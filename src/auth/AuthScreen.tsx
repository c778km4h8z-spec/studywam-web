import { authCopy } from "../copy/auth.ts";
import { paperCompletionCopy as paperCopy } from "../copy/paperCompletion.ts";
import WordmarkLogo from "../ui/WordmarkLogo.tsx";
import StudyMascot from "../mascot/StudyMascot.tsx";
import { useAppTheme, type ThemeName } from "../theme.ts";
import PencilDefs from "../ui/PencilDefs.tsx";
import PencilFrame from "../ui/PencilFrame.tsx";
import PencilWave from "../ui/PencilWave.tsx";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Download, Eye, EyeOff, KeyRound, Loader2 } from "lucide-react";
import { useAuth } from "./AuthContext.tsx";
import LanguageSwitch from "../i18n/LanguageSwitch.tsx";

import {
  isSignupOtpComplete,
  normalizeSignupOtp,
  SIGNUP_OTP_RESEND_SECONDS,
  signupOtpResendLabel,
} from "./signupOtp.ts";
import { authRedirectUrl, supabase } from "./supabase.ts";
import "./cover.css";
import "./paperAuth.css";
import { ACCOUNT_LOCALE_KEY } from "../i18n/accountLocale.ts";
import { getLocale } from "../i18n/locale.ts";
import { describeAuthError, isExistingAccountSignup, authFailureReference, type AuthFailure } from "./authErrors.ts";
import { authDemoEnabled } from "../../shared/runtimeFlags.ts";
import { CaptchaSlot, isTurnstileConfigured, type CaptchaAction } from "./turnstile.ts";
import { resendSignupArgs, resetPasswordArgs, signInArgs, signInWithOAuthArgs, signUpArgs, type OAuthProvider } from "./authRequests.ts";
import TurnstileWidget from "./TurnstileWidget.tsx";
import { demoCopy } from "../copy/demo.ts";
import { RootShellMarker } from "../app/rootFlags.ts";

const DemoPage = lazy(() => import("../demo/DemoPage.tsx"));

function coverWasSeen(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem("swam-cover-seen") === "1";
  } catch {
    return false;
  }
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <label className="swam-field" htmlFor={id}>
        <span className="paper-auth-caption">{label}</span>
        <input
          id={id}
          type={visible ? "text" : "password"}
          placeholder={label}
          aria-label={label}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          autoComplete={autoComplete}
          minLength={8}
          required
        />
        <button
          type="button"
          className="swam-field__toggle"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? authCopy.hidePassword : authCopy.showPassword}
        >
          {visible ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
    </label>
  );
}

function CoverIntro({ onDemo }: { onDemo?: () => void }) {
  return <section className="paper-auth-intro" aria-label={paperCopy.introLabel}>
    <div className="paper-auth-brand"><StudyMascot /><WordmarkLogo /><h1 className="swam-title">{paperCopy.slogan}</h1></div>
    {onDemo && <div className="swam-demo-entry">
      <button type="button" className="msc-btn msc-btn-secondary" data-demo-entry onClick={onDemo}>{demoCopy.entry}</button>
      <p>{demoCopy.offline}</p>
    </div>}
    <div className="swam-modules"><PencilWave width={320} />{paperCopy.features.map(feature => <div className="swam-module" key={feature.title}><span className="paper-auth-circle" aria-hidden="true" /><div><div className="swam-module__name">{feature.title}</div><div className="swam-module__desc">{feature.description}</div></div></div>)}</div>
    <div className="swam-android-download">
      <div className="swam-android-download__action">
        <a
          className="swam-android-download__link"
          href="/api/android/apks/debug/studywam-0.7.1-preview-debug.apk"
          download="studywam-0.7.1-preview-debug.apk"
          aria-describedby="android-download-requirements"
        >
          <Download size={18} aria-hidden="true" />
          {authCopy.downloadAndroid}
        </a>
        <span className="swam-android-download__badge">{authCopy.androidPreview}</span>
      </div>
      <p id="android-download-requirements">{authCopy.androidRequirements}</p>
    </div>
  </section>;
}

type AuthMode = "signin" | "signup" | "signup-otp" | "forgot" | "recovery";

export default function AuthScreen({ admin = false, theme: selectedTheme }: { admin?: boolean; theme?: ThemeName }) {
  const timeTheme = useAppTheme();
  const { configured, recoveryMode, finishRecovery } = useAuth();
  const seen = useRef(coverWasSeen());
  const [mode, setMode] = useState<AuthMode>(recoveryMode ? "recovery" : "signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pendingSignupEmail, setPendingSignupEmail] = useState("");
  const [signupOtp, setSignupOtp] = useState("");
  const [resendSeconds, setResendSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [failure, setFailure] = useState<AuthFailure | null>(null);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [demoOpen, setDemoOpen] = useState(false);
  // Turnstile (only with VITE_TURNSTILE_SITE_KEY): each request takes the single-use token, then the widget issues a new one.
  const captcha = useRef(new CaptchaSlot()).current;
  const [captchaReset, setCaptchaReset] = useState(0);
  const captchaAction: CaptchaAction | null = mode === "signin" ? "signin" : mode === "signup" ? "signup"
    : mode === "forgot" ? "reset_password" : mode === "signup-otp" ? "resend_otp" : null;
  /** The token for a protected request, or null after showing "checking" when Turnstile has not issued one yet. */
  const takeCaptcha = (): string | null | false => {
    if (!isTurnstileConfigured) return null;
    if (!captcha.ready) { setNotice(authCopy.captchaPending); return false; }
    return captcha.take();
  };
  const renewCaptcha = () => { if (isTurnstileConfigured) setCaptchaReset(value => value + 1); };
  const returnFocusRef = useRef<"entry" | "signup" | null>(null);
  const demoAvailable = !admin && !recoveryMode && (mode === "signin" || mode === "signup")
    && authDemoEnabled(import.meta.env);
  const openDemo = demoAvailable ? () => setDemoOpen(true) : undefined;

  useEffect(() => {
    if (demoOpen || !returnFocusRef.current) return;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    document.querySelector<HTMLElement>(target === "signup" ? "#auth-email" : "[data-demo-entry]")?.focus({ preventScroll: false });
  }, [demoOpen]);
  const showAuthError = (value: unknown, operation: string) => {
    const detail = describeAuthError(value);
    setError(detail.message); setFailure(detail);
    setProblem(authFailureReference(detail, operation));
  };

  useEffect(() => {
    try {
      window.sessionStorage.setItem("swam-cover-seen", "1");
    } catch {
      // 隐私模式或浏览器禁用存储时，封面仍然可以正常使用。
    }
  }, []);

  useEffect(() => {
    if (recoveryMode) setMode("recovery");
  }, [recoveryMode]);

  useEffect(() => {
    if (mode !== "signup-otp" || resendSeconds <= 0) return undefined;
    const timer = window.setTimeout(() => {
      setResendSeconds((current) => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [mode, resendSeconds]);

  const title = useMemo(() => {
    if (mode === "signup") return authCopy.createStudyAccount;
    if (mode === "signup-otp") return authCopy.enterOtp;
    if (mode === "forgot") return authCopy.forgotPassword;
    if (mode === "recovery") return authCopy.setPassword;
    return admin ? authCopy.adminSignIn : authCopy.studySignIn;
  }, [admin, mode]);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setPassword("");
    setConfirmPassword("");
    setPendingSignupEmail("");
    setSignupOtp("");
    setResendSeconds(0);
    setError("");
    setNotice("");
  };

  const editSignupEmail = () => {
    setEmail(pendingSignupEmail);
    setMode("signup");
    setPendingSignupEmail("");
    setSignupOtp("");
    setResendSeconds(0);
    setError("");
    setNotice("");
  };

  const resendSignupOtp = async () => {
    if (!supabase || busy || resendSeconds > 0 || !pendingSignupEmail) return;
    setError("");
    setNotice("");
    const captchaToken = takeCaptcha();
    if (captchaToken === false) return;
    setBusy(true);

    try {
      const { error: authError } = await supabase.auth.resend(resendSignupArgs(pendingSignupEmail, authRedirectUrl(), captchaToken));
      if (authError) throw authError;
      setSignupOtp("");
      setResendSeconds(SIGNUP_OTP_RESEND_SECONDS);
      setNotice(authCopy.otpResent);
    } catch (authError) {
      showAuthError(authError, "resend");
    } finally {
      setBusy(false);
      renewCaptcha();
    }
  };

  const signInWithOAuth = async (provider: OAuthProvider) => {
    if (!supabase || busy || admin || (mode !== "signin" && mode !== "signup")) return;
    setError("");
    setNotice("");
    setFailure(null);
    setProblem("");
    setBusy(true);
    try {
      const { error: authError } = await supabase.auth.signInWithOAuth(signInWithOAuthArgs(provider, authRedirectUrl()));
      if (authError) throw authError;
    } catch (authError) {
      showAuthError(authError, "oauth");
    } finally {
      setBusy(false);
    }
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || busy) return;
    setError("");
    setNotice("");
    // Sign-in, sign-up and the reset email carry a Turnstile token; the code check and setting a new password do not.
    const protectedRequest = mode === "signin" || mode === "signup" || mode === "forgot";
    const captchaToken = protectedRequest ? takeCaptcha() : null;
    if (captchaToken === false) return;
    setBusy(true);

    try {
      if (mode === "signin") {
        const { error: authError } = await supabase.auth.signInWithPassword(signInArgs(email.trim(), password, captchaToken));
        if (authError) throw authError;
      } else if (mode === "signup") {
        if (password !== confirmPassword) throw { code: "password_mismatch" };
        // 注册验证码邮件按 data 里的语言选模板里的中文或英文。
        const { data, error: authError } = await supabase.auth.signUp(signUpArgs(email.trim(), password, authRedirectUrl(), { [ACCOUNT_LOCALE_KEY]: getLocale() }, captchaToken));
        if (authError) throw authError;
        if (isExistingAccountSignup(data)) {
          // 保留邮箱，直接回到登录页；这时不会有验证码邮件。
          switchMode("signin");
          showAuthError({ code: "user_already_exists" }, "signup");
          return;
        }
        if (!data.session) {
          setPendingSignupEmail(email.trim());
          setSignupOtp("");
          setResendSeconds(SIGNUP_OTP_RESEND_SECONDS);
          setMode("signup-otp");
          setNotice(authCopy.otpMaybeSent);
          setPassword("");
          setConfirmPassword("");
        }
      } else if (mode === "signup-otp") {
        if (!isSignupOtpComplete(signupOtp)) throw { code: "incomplete_otp" };
        const { error: authError } = await supabase.auth.verifyOtp({
          email: pendingSignupEmail,
          token: signupOtp,
          type: "email",
        });
        if (authError) throw authError;
        setNotice(authCopy.verifiedSigningIn);
      } else if (mode === "forgot") {
        const { error: authError } = await supabase.auth.resetPasswordForEmail(email.trim(), resetPasswordArgs(authRedirectUrl(), captchaToken));
        if (authError) throw authError;
        setNotice(authCopy.resetSent);
      } else if (mode === "recovery") {
        if (password !== confirmPassword) throw { code: "password_mismatch" };
        const { error: authError } = await supabase.auth.updateUser({ password });
        if (authError) throw authError;
        finishRecovery();
        setNotice(authCopy.passwordUpdated);
      }
    } catch (authError) {
      showAuthError(authError, mode);
    } finally {
      setBusy(false);
      if (protectedRequest) renewCaptcha();
    }
  };

  if (demoOpen && demoAvailable) return <Suspense fallback={<main className="swam-cover" data-theme={selectedTheme || timeTheme}>
    <RootShellMarker shell="swam-cover" theme={selectedTheme || timeTheme} />
    <p role="status">{demoCopy.title}</p>
  </main>}><DemoPage theme={selectedTheme || timeTheme} onBack={() => {
    returnFocusRef.current = "entry";
    setDemoOpen(false);
  }} onSignup={() => {
    switchMode("signup");
    returnFocusRef.current = "signup";
    setDemoOpen(false);
  }} /></Suspense>;

  if (!configured) {
    return (
      <main className="swam-cover" data-theme={selectedTheme || timeTheme} data-seen={seen.current ? "1" : undefined}>
      <RootShellMarker shell="swam-cover" theme={selectedTheme || timeTheme} />
      <PencilDefs />
        <div className="swam-cover__inner">
          <CoverIntro onDemo={openDemo} />
          <section className="swam-config-error" role="alert">
            <KeyRound size={30} aria-hidden="true" />
            <h1>{authCopy.serviceUnavailable}</h1>
            <p>{authCopy.tryLater}</p>
          </section>
        </div>
      </main>
    );
  }

  const needsPassword = ["signin", "signup", "recovery"].includes(mode);
  const needsEmail = !["recovery", "signup-otp"].includes(mode);
  const headingCopy = admin
    ? authCopy.adminHint
    : mode === "signup-otp"
      ? authCopy.otpHint
      : authCopy.emailHint;

  return (
    <main className="swam-cover" data-theme={selectedTheme || timeTheme} data-seen={seen.current ? "1" : undefined}>
      <RootShellMarker shell="swam-cover" theme={selectedTheme || timeTheme} />
      <PencilDefs />
      <div className="swam-cover__inner">
        <CoverIntro onDemo={openDemo} />

        <form className="swam-card paper-sheet" onSubmit={submit}><PencilFrame inset={10} />
          <h2 className="swam-card__title">{title}</h2>


          {!admin && !recoveryMode && mode !== "signup-otp" && (
            <div className="swam-segmented" role="tablist" aria-label={authCopy.tabs}>
              <button type="button" role="tab" aria-selected={mode === "signin"} onClick={() => switchMode("signin")}>{authCopy.signIn}</button>
              <button type="button" role="tab" aria-selected={mode === "signup"} onClick={() => switchMode("signup")}>{authCopy.signUp}</button>
            </div>
          )}

          {!admin && (mode === "signin" || mode === "signup") && (
            <div className="paper-auth-oauth">
              <div className="paper-auth-oauth__buttons">
                <button type="button" className="msc-btn msc-btn-secondary" disabled={busy} onClick={() => void signInWithOAuth("google")}>{authCopy.continueWithGoogle}</button>
              </div>
              <p className="paper-auth-oauth__divider">{authCopy.orUseEmail}</p>
            </div>
          )}

          {mode === "signup-otp" && (
            <p className="swam-otp-meta">{authCopy.otpSentTo(pendingSignupEmail)}</p>
          )}

          <div className="swam-fields">
            {needsEmail && (
              <label className="swam-field" htmlFor="auth-email">
                <span className="paper-auth-caption">{authCopy.email}</span>
                <input
                  id="auth-email"
                  type="email"
                  placeholder={authCopy.email}
                  aria-label={authCopy.email}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  inputMode="email"
                  required
                />
              </label>
            )}

            {needsPassword && (
              <PasswordField
                id="auth-password"
                label={mode === "recovery" ? authCopy.newPassword : authCopy.password}
                value={password}
                onChange={setPassword}
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
              />
            )}

            {mode === "signup-otp" && (
              <div className="swam-otp-field">
                <label className="swam-field swam-field--otp" htmlFor="auth-signup-otp">
                  <KeyRound size={17} aria-hidden="true" />
                  <input
                    id="auth-signup-otp"
                    type="text"
                    placeholder={authCopy.otp}
                    aria-label={authCopy.otp}
                    value={signupOtp}
                    onChange={(event) => setSignupOtp(normalizeSignupOtp(event.target.value))}
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={6}
                    aria-describedby="auth-signup-otp-help"
                    autoFocus
                    required
                  />
                </label>
                <small id="auth-signup-otp-help" className="swam-field__help">{authCopy.otpHelp}</small>
              </div>
            )}

            {["signup", "recovery"].includes(mode) && (
              <PasswordField
                id="auth-confirm-password"
                label={authCopy.confirmPassword}
                value={confirmPassword}
                onChange={setConfirmPassword}
                autoComplete="new-password"
              />
            )}
          </div>

          {mode === "signin" && (
            <div className="swam-card__foot">
              <button type="button" onClick={() => switchMode("forgot")}>{authCopy.forgot}</button>
            </div>
          )}

          {notice && <p className="swam-notice" aria-live="polite">{notice}</p>}
          {error && <div className="swam-error auth-error-panel" role="alert">
            <p>{error}</p>
            {failure?.canVerify && (mode === "signup" || mode === "signin") && <button type="button" className="msc-btn msc-btn-ghost" onClick={() => {
              setPendingSignupEmail(email.trim()); setSignupOtp(""); setMode("signup-otp");
              setPassword(""); setConfirmPassword(""); setError(""); setNotice("");
            }}>{authCopy.receivedCode}</button>}
            {failure?.needsSupport && <details className="auth-problem-details">
              <summary>{authCopy.problemDetails}</summary>
              <code>{problem}</code>
              <button type="button" className="msc-btn msc-btn-ghost" onClick={async () => {
                try { await navigator.clipboard.writeText(problem); setNotice(authCopy.problemCopied); }
                catch { setNotice(authCopy.problemCopyFailed); }
              }}>{authCopy.copyProblem}</button>
            </details>}
          </div>}

          {isTurnstileConfigured && captchaAction && <TurnstileWidget key={captchaAction} action={captchaAction} theme={selectedTheme || timeTheme}
            resetKey={captchaReset} onToken={token => captcha.set(token)} />}
          <button className="swam-submit msc-btn msc-btn-primary" type="submit" disabled={busy}>
            {busy && <Loader2 className="payment-spin" size={17} />}
            {mode === "signin" && authCopy.signIn}
            {mode === "signup" && authCopy.createAccount}
            {mode === "signup-otp" && authCopy.verifySignIn}
            {mode === "forgot" && authCopy.sendReset}
            {mode === "recovery" && authCopy.savePassword}
          </button>

          {mode === "forgot" && (
            <div className="swam-card__foot">
              <button type="button" onClick={() => switchMode("signin")}>{authCopy.backToSignIn}</button>
            </div>
          )}

          {mode === "signup-otp" && (
            <div className="swam-otp-actions">
              <button
                type="button"
                onClick={resendSignupOtp}
                disabled={busy || resendSeconds > 0}
              >
                {signupOtpResendLabel(resendSeconds)}
              </button>
              <button type="button" onClick={editSignupEmail} disabled={busy}>{authCopy.editEmail}</button>
              <button type="button" onClick={() => switchMode("signin")} disabled={busy}>{authCopy.backToSignIn}</button>
            </div>
          )}
          <p className="swam-card__note">{headingCopy}</p>
        </form>
        <LanguageSwitch className="paper-auth-language" />
      </div>
    </main>
  );
}
