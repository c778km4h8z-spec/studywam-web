import type { AuthSessionGetter } from "./sessionRequest.ts";
export type ActorBoundSessionGetter = (...args: Parameters<AuthSessionGetter>) => Promise<Awaited<ReturnType<AuthSessionGetter>>>;
/** A 401 retry may refresh credentials, but may never change the request's owner. */
export function actorBoundSession(ownerId: string, getSession: AuthSessionGetter | undefined,
  isCurrent: () => boolean, signal?: AbortSignal): ActorBoundSessionGetter | undefined {
  if (!getSession) return;
  return async options => {
    const assertCurrent = () => {
      signal?.throwIfAborted();
      if (!ownerId || !isCurrent()) throw new DOMException("Account changed", "AbortError");
    };
    assertCurrent();
    const session = await getSession(options);
    assertCurrent();
    if (session == null) return session;
    if ((session as { user?: { id?: unknown } } | null)?.user?.id !== ownerId) throw new DOMException("Account changed", "AbortError");
    return session;
  };
}
