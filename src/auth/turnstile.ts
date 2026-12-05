/** Cloudflare Turnstile for sign-in, sign-up, password reset and resending the sign-up code. Supabase verifies the token
 * (Auth → Attack Protection), so the Worker is not involved. With no site key (and not the production project) nothing changes. */
export type TurnstileRenderOptions = {
  sitekey: string; action: string; appearance: "interaction-only"; theme: "light" | "dark"; language: string;
  callback: (token: string) => void; "expired-callback": () => void; "error-callback": () => void; "timeout-callback": () => void;
};
export type TurnstileApi = {
  render: (element: HTMLElement, options: TurnstileRenderOptions) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId: string) => void;
  getResponse: (widgetId?: string) => string | undefined;
};
declare global { interface Window { turnstile?: TurnstileApi } }

export type CaptchaAction = "signin" | "signup" | "reset_password" | "resend_otp";
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** Production Supabase has CAPTCHA protection on, so a build pointed at it without the key locks everyone out
 * (2026-10-28 incident). The key is public; the build variable still wins when set. */
const PRODUCTION_SUPABASE_URL = "https://wmsabxokdcmjahqxmbar.supabase.co";
const PRODUCTION_SITE_KEY = "0x4AAAAAAFY7qypBut4-LMW9";

/** The public site key, compiled in at build time (it is not a secret). */
export const turnstileSiteKey = (env: Record<string, unknown> | undefined = import.meta.env) => {
  const configured = String(env?.VITE_TURNSTILE_SITE_KEY || "").trim();
  if (configured) return configured;
  return String(env?.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "") === PRODUCTION_SUPABASE_URL ? PRODUCTION_SITE_KEY : "";
};
export const isTurnstileConfigured = Boolean(turnstileSiteKey());

let loading: Promise<TurnstileApi> | null = null;
/** Loads the Turnstile script once; a failed load can be retried. */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ||= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT; script.async = true; script.defer = true;
    script.onload = () => window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile_unavailable"));
    script.onerror = () => { script.remove(); reject(new Error("turnstile_load_failed")); };
    document.head.appendChild(script);
  }).catch(error => { loading = null; throw error; });
  return loading;
}

/** Supabase request options with the token when Turnstile is configured; without it, the options stay exactly as before. */
export function withCaptcha<T extends object>(options: T, token: string | null, configured = isTurnstileConfigured): T & { captchaToken?: string } {
  return configured && token ? { ...options, captchaToken: token } : options;
}

/** A token is single-use: each request takes it, which clears it until the widget issues a new one. */
export class CaptchaSlot {
  private token: string | null = null;
  set(token: string | null) { this.token = token; }
  get ready() { return Boolean(this.token); }
  take(): string | null { const token = this.token; this.token = null; return token; }
}
