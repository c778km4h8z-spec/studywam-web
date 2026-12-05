// Synthetic identity has no real credential and cannot authenticate remotely.
let user = { id: "notebooks-local-acceptance", email: "fixture@example.invalid", user_metadata: { learning_stage: "high" }, app_metadata: {}, aud: "authenticated", created_at: "2026-09-01T00:00:00Z" };
let session = { user, access_token: "local-fixture-not-a-credential", refresh_token: "local-only", expires_at: 4102444800, expires_in: 3600, token_type: "bearer" };
const listeners = new Set<(event: string, value: typeof session) => void>();
export function switchFixtureOwner(id: string) {
  user = { ...user, id }; session = { ...session, user, access_token: `local-fixture-${id}` };
  for (const listener of listeners) listener("SIGNED_IN", session);
}
export const isSupabaseConfigured = true;
export const authRedirectUrl = () => location.origin;
export const supabase = {
  auth: {
    updateUser: async () => ({ data: { user }, error: null }),
    getSession: async () => ({ data: { session }, error: null }),
    refreshSession: async () => ({ data: { session }, error: null }),
    getUser: async () => ({ data: { user }, error: null }),
    onAuthStateChange: (listener: (event: string, value: typeof session) => void) => { (window as unknown as { switchFixtureOwner: typeof switchFixtureOwner }).switchFixtureOwner = switchFixtureOwner; listeners.add(listener); return { data: { subscription: { unsubscribe() { listeners.delete(listener); } } } }; },
    signOut: async () => ({ error: null }),
  },
};
