// Signed out. Every protected Auth call is recorded with its arguments; nothing reaches a real service.
type Call = { op: string; args: unknown[] };
const audit = () => ((window as unknown as { turnstileAudit: { calls: Call[] } }).turnstileAudit ||= { calls: [] } as never);
function record(op: string, args: unknown[], result: unknown = { data: { user: null, session: null }, error: { message: "Fixture: request recorded", code: "fixture_disabled" } }) {
  audit().calls.push({ op, args: JSON.parse(JSON.stringify(args)) });
  return Promise.resolve(result);
}
export const isSupabaseConfigured = true;
export const authRedirectUrl = () => location.origin;
export const supabase = {
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    refreshSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signInWithPassword: (...args: unknown[]) => record("signInWithPassword", args),
    // A new account: no session yet, so the screen moves on to the emailed code.
    signUp: (...args: unknown[]) => record("signUp", args, { data: { user: { identities: [{}] }, session: null }, error: null }),
    resend: (...args: unknown[]) => record("resend", args, { data: {}, error: null }),
    verifyOtp: (...args: unknown[]) => record("verifyOtp", args),
    resetPasswordForEmail: (...args: unknown[]) => record("resetPasswordForEmail", args, { data: {}, error: null }),
    updateUser: (...args: unknown[]) => record("updateUser", args),
    signOut: async () => ({ error: null }),
  },
};
