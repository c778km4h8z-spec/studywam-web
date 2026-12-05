// Synthetic identity has no real credential and cannot authenticate remotely.
const user = { id: "notebooks-local-acceptance", email: "fixture@example.invalid", user_metadata: { learning_stage: "high" }, app_metadata: {}, aud: "authenticated", created_at: "2026-09-01T00:00:00Z" };
// H1 opt-in exercises draft-image ownership parsing with an unsigned, local-only claim.
const inkFixture = location.hostname === "127.0.0.1" && new URLSearchParams(location.search).get("smoothInk") === "1";
const localToken = inkFixture ? `fixture.${btoa(JSON.stringify({ sub: user.id }))}.unsigned` : "local-fixture-not-a-credential";
const session = { user, access_token: localToken, refresh_token: "local-only", expires_at: 4102444800, expires_in: 3600, token_type: "bearer" };
export const isSupabaseConfigured = true;
export const authRedirectUrl = () => location.origin;
export const supabase = {
  auth: {
    updateUser: async () => ({ data: { user }, error: null }),
    getSession: async () => ({ data: { session }, error: null }),
    refreshSession: async () => ({ data: { session }, error: null }),
    getUser: async () => ({ data: { user }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    signOut: async () => ({ error: null }),
  },
};
