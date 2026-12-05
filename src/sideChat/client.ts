import { parseSideChatRequest, type SideChatRequest, type SidePair, type SideSnapshot } from "../../shared/sideChat.ts";
import { fetchWithAuthRetry, awaitWithAbort, AuthSessionError, type AuthSessionGetter, type FetchWithAuthRetryOptions } from "../auth/sessionRequest.ts";
import { sideChatCopy as copy } from "../copy/sideChat.ts";

class SideChatRequestError extends Error {}

/** Do not retry an old snapshot using a newly signed-in account’s credentials. */
export function sideChatSessionGetter(ownerId: string, refresh: AuthSessionGetter): AuthSessionGetter {
  return async options => {
    const session = await refresh(options) as (Awaited<ReturnType<AuthSessionGetter>> & { user?: { id?: string } });
    if (!ownerId || session?.user?.id !== ownerId) throw new Error(copy.failed);
    return session;
  };
}

export async function requestSideChat(input: SideChatRequest, auth: Pick<FetchWithAuthRetryOptions, "accessToken" | "getSession" | "signal" | "fetchImpl">): Promise<string> {
  const signal = auth.signal ? AbortSignal.any([auth.signal, AbortSignal.timeout(50_000)]) : AbortSignal.timeout(50_000);
  try {
  const response = await fetchWithAuthRetry("/api/side-chat", {
    ...auth, signal,
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  const data = await awaitWithAbort(response.json(), signal) as { ok?: boolean; answer?: string; error?: string };
  if (!response.ok || !data?.ok || !data.answer?.trim()) throw new SideChatRequestError(data?.error || copy.failed);
  return data.answer;
  } catch (error) {
    if (error instanceof SideChatRequestError || error instanceof AuthSessionError) throw error;
    throw new Error(copy.failed);
  }
}
export type SideChatState = { snapshot: SideSnapshot; pairs: SidePair[]; question: string; busy: boolean; error: string };
/** One controller per mounted owner + session. No global caches or persisted private text. */
export class SideChatController {
  state: SideChatState;
  private flight: AbortController | null = null;
  private generation = 0;
  private disposed = false;
  private changed: (state: SideChatState) => void;
  constructor(snapshot: SideSnapshot, changed: (state: SideChatState) => void) {
    this.changed = changed;
    this.state = { snapshot: structuredClone(snapshot), pairs: [], question: "", busy: false, error: "" };
  }
  private update(patch: Partial<SideChatState>) { this.state = { ...this.state, ...patch }; if (!this.disposed) this.changed(this.state); }
  stop() { this.generation++; this.flight?.abort(); this.flight = null; this.update({ busy: false, error: copy.stopped }); }
  dispose() { this.disposed = true; this.stop(); }
  async ask(question: string, call: (input: SideChatRequest, signal: AbortSignal) => Promise<string>) {
    if (this.disposed || this.state.busy) return;
    const input = parseSideChatRequest({ snapshot: this.state.snapshot, pairs: this.state.pairs, question });
    if (!input) { this.update({ question, error: copy.invalid }); return; }
    const generation = ++this.generation;
    const controller = new AbortController();
    this.flight = controller;
    this.update({ question: input.question, busy: true, error: "" });
    try {
      const answer = await call(input, controller.signal);
      if (this.disposed || generation !== this.generation || controller.signal.aborted) return;
      this.update({ pairs: [...this.state.pairs, { question: input.question, answer }], question: "", busy: false });
    } catch (error) {
      if (this.disposed || generation !== this.generation) return;
      this.update({ busy: false, error: controller.signal.aborted ? copy.stopped : (error instanceof Error ? error.message : copy.failed) });
    } finally { if (this.flight === controller) this.flight = null; }
  }
}
