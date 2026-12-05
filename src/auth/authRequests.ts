import { isTurnstileConfigured, withCaptcha } from "./turnstile.ts";

export type OAuthProvider = "google" | "apple";

export const signInWithOAuthArgs = (provider: OAuthProvider, redirectTo: string) => ({
  provider,
  options: { redirectTo, skipBrowserRedirect: false },
});

/** Arguments for the four Supabase Auth calls that Turnstile protects. With Turnstile configured and a token, each
 * carries `captchaToken`; otherwise they are exactly what they were before Turnstile. */
export const signInArgs = (email: string, password: string, token: string | null, configured = isTurnstileConfigured) =>
  configured && token ? { email, password, options: { captchaToken: token } } : { email, password };

export const signUpArgs = (email: string, password: string, emailRedirectTo: string, data: Record<string, unknown>, token: string | null, configured = isTurnstileConfigured) =>
  ({ email, password, options: withCaptcha({ emailRedirectTo, data }, token, configured) });

export const resetPasswordArgs = (redirectTo: string, token: string | null, configured = isTurnstileConfigured) =>
  withCaptcha({ redirectTo }, token, configured);

export const resendSignupArgs = (email: string, emailRedirectTo: string, token: string | null, configured = isTurnstileConfigured) =>
  ({ type: "signup" as const, email, options: withCaptcha({ emailRedirectTo }, token, configured) });
