import type { Session, User } from "@supabase/supabase-js";

export interface AuthUserReader {
  getUser: () => Promise<{
    data?: { user?: User | null };
    error?: unknown | null;
  }>;
}

/**
 * getSession() may return an unexpired browser-cached user object. Read the
 * user from Supabase Auth when restoring the app so account metadata such as
 * learning_stage is not treated as browser-local state.
 */
export async function hydrateSessionUser(
  auth: AuthUserReader,
  session: Session | null,
): Promise<Session | null> {
  if (!session) return null;

  try {
    const result = await auth.getUser();
    const canonicalUser = result?.data?.user;
    if (result?.error || !canonicalUser || canonicalUser.id !== session.user.id) {
      return session;
    }
    return { ...session, user: canonicalUser };
  } catch {
    // Keep the valid cached session during a transient network failure. The
    // next resume/refresh can try the canonical account read again.
    return session;
  }
}

/**
 * A regular getSession()/SIGNED_IN event can repeat the same cached session
 * after the canonical user was loaded. Keep the newer in-memory user metadata
 * while still accepting a genuinely new access token or account.
 */
export function preserveCurrentUserForSameSession(
  current: Session | null,
  next: Session | null,
): Session | null {
  if (!current || !next) return next;
  if (current.access_token !== next.access_token || current.user.id !== next.user.id) {
    return next;
  }
  return { ...next, user: current.user };
}
