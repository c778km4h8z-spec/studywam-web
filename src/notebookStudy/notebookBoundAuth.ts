import type { AuthFailureCallback, AuthSessionGetter } from "../auth/sessionRequest.ts";
import { notebookStudyCopy as copy } from "../copy/notebookStudy.ts";

export type NotebookAuthScope = { ownerId: string; currentOwnerId: () => string };

/** A refreshed token must still belong to the actor that started this book request. */
export function createNotebookBoundAuth(options: NotebookAuthScope & {
  getSession?: AuthSessionGetter; onAuthFailure?: AuthFailureCallback;
}, controller: AbortController) {
  const assertCurrent = () => {
    if (!options.ownerId || options.currentOwnerId() !== options.ownerId) stopActor();
    controller.signal.throwIfAborted();
  };
  const stopActor = (): never => {
    const error = Object.assign(new Error(copy.actorChanged), { name: "AbortError", reason: "notebook_actor_changed" });
    controller.abort(error);
    throw error;
  };
  return {
    assertCurrent,
    getSession: options.getSession ? (async refreshOptions => {
      assertCurrent();
      const session = await options.getSession!(refreshOptions);
      const refreshedOwner = (session as { user?: { id?: unknown } } | null | undefined)?.user?.id;
      if (refreshedOwner !== options.ownerId) stopActor();
      assertCurrent();
      return session;
    }) as AuthSessionGetter : undefined,
    // React can lag behind an SDK account change even after a same-actor refresh.
    // Report expiration through the request; only Auth owns the current session.
    onAuthFailure: undefined,
  };
}
