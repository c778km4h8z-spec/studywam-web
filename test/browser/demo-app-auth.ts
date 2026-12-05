// Configured but signed out. Session reads are synthetic and never use a credential.
import type { DemoAudit } from "./demo-app-bootstrap.ts";

function denied(operation: string) {
  (window as unknown as { demoAudit: DemoAudit }).demoAudit.authMutations.push(operation);
  return Promise.resolve({ data: { user: null, session: null }, error: { message: "Auth mutations disabled in local demo acceptance", code: "fixture_disabled" } });
}

export const isSupabaseConfigured = true;
export const authRedirectUrl = () => location.origin;
export const supabase = {
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signInWithPassword: () => denied("signInWithPassword"),
    signUp: () => denied("signUp"),
    resend: () => denied("resend"),
    verifyOtp: () => denied("verifyOtp"),
    resetPasswordForEmail: () => denied("resetPasswordForEmail"),
    updateUser: () => denied("updateUser"),
    signOut: () => denied("signOut"),
  },
};
