type User = { id: string; email: string; user_metadata: { learning_stage: string }; app_metadata: Record<string, unknown>; aud: string; created_at: string };
type Session = { user: User; access_token: string; refresh_token: string; expires_at: number; expires_in: number; token_type: string };
const params = new URLSearchParams(location.search);
let user: User = { id: sessionStorage.getItem('combined-current-owner') || 'combined-owner-a', email: 'combined-fixture@example.invalid', user_metadata: { learning_stage: 'high' }, app_metadata: {}, aud: 'authenticated', created_at: '2026-10-01T00:00:00Z' };
let session: Session | null = params.get('auth') === 'guest' ? null : { user, access_token: 'combined-local-no-credential', refresh_token: 'local-only', expires_at: 4102444800, expires_in: 3600, token_type: 'bearer' };
const listeners = new Set<(event: string, session: Session | null) => void>();
export function switchCombinedOwner(id: string | null) {
  if (id) { user = { ...user, id }; session = { user, access_token: `combined-local-${id}`, refresh_token: 'local-only', expires_at: 4102444800, expires_in: 3600, token_type: 'bearer' }; sessionStorage.setItem('combined-current-owner', id); }
  else session = null;
  for (const listener of listeners) listener(id ? 'SIGNED_IN' : 'SIGNED_OUT', session);
}
Object.assign(window, { switchCombinedOwner });
export const isSupabaseConfigured = true;
export const authRedirectUrl = () => location.origin;
export const supabase = { auth: {
  getSession: async () => ({ data: { session }, error: null }), refreshSession: async () => ({ data: { session }, error: null }), getUser: async () => ({ data: { user: session?.user || null }, error: null }),
  updateUser: async () => ({ data: { user }, error: null }),
  onAuthStateChange: (listener: (event: string, value: Session | null) => void) => { listeners.add(listener); return { data: { subscription: { unsubscribe() { listeners.delete(listener); } } } }; },
  signOut: async () => { switchCombinedOwner(null); return { error: null }; },
} };
