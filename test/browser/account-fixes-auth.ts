import { supabase as signedIn } from "./a4-app-auth.ts";
export { isSupabaseConfigured, authRedirectUrl } from "./a4-app-auth.ts";
// existing：模拟已注册邮箱，Supabase 返回 identities 为空的占位用户、不发邮件。
const fixture = { error: null as Record<string, unknown> | null, existing: false, signups: 0, verifications: 0, resends: 0 };
(window as unknown as { fixtureAuth: typeof fixture }).fixtureAuth = fixture;
export const supabase = new URLSearchParams(location.search).has("signedout") ? {
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signUp: async () => { fixture.signups++; return { data: { session: null, ...(fixture.existing ? { user: { identities: [] } } : {}) }, error: fixture.error }; },
    verifyOtp: async () => { fixture.verifications++; return { data: { session: null }, error: fixture.error }; },
    resend: async () => { fixture.resends++; return { error: fixture.error }; },
  },
} : signedIn;
