// Local acceptance identities never contain a real credential or contact address.
if (location.hostname !== "127.0.0.1" || location.port !== "5197") throw new Error("Local acceptance origin required");
const params = new URLSearchParams(location.search);
const defaultOwner = "notebooks-local-acceptance";
type FixtureUser = { id: string; email: string; user_metadata: Record<string, unknown>; app_metadata: Record<string, unknown>; aud: string; created_at: string };
type FixtureSession = { user: FixtureUser; access_token: string; refresh_token: string; expires_at: number; expires_in: number; token_type: string };
const makeSession = (id: string): FixtureSession => ({
  user: { id, email: "fixture@example.invalid", user_metadata: { learning_stage: "high" }, app_metadata: {}, aud: "authenticated", created_at: "2026-09-01T00:00:00Z" },
  access_token: `local-fixture-${id}`, refresh_token: "local-only", expires_at: 4102444800, expires_in: 3600, token_type: "bearer",
});
let session: FixtureSession | null = params.has("signedout") ? null : makeSession(params.get("owner") || localStorage.getItem("qa-help-owner") || defaultOwner);
const listeners = new Set<(event: string, value: FixtureSession | null) => void>();
export function switchFixtureOwner(id: string | null) {
  session = id ? makeSession(id) : null;
  if (id) localStorage.setItem("qa-help-owner", id); else localStorage.removeItem("qa-help-owner");
  for (const listener of listeners) listener(id ? "SIGNED_IN" : "SIGNED_OUT", session);
}
export const isSupabaseConfigured = true;
export const authRedirectUrl = () => location.origin;
export const supabase = {
  auth: {
    updateUser: async () => ({ data: { user: session?.user || null }, error: null }),
    getSession: async () => ({ data: { session }, error: null }),
    refreshSession: async () => ({ data: { session }, error: null }),
    getUser: async () => ({ data: { user: session?.user || null }, error: null }),
    onAuthStateChange: (listener: (event: string, value: FixtureSession | null) => void) => {
      (window as unknown as { switchFixtureOwner: typeof switchFixtureOwner }).switchFixtureOwner = switchFixtureOwner;
      listeners.add(listener);
      return { data: { subscription: { unsubscribe() { listeners.delete(listener); } } } };
    },
    signOut: async () => { switchFixtureOwner(null); return { error: null }; },
  },
};
