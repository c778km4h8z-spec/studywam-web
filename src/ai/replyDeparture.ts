/** One-shot boundary save before replacing a conversation. Never saves per token. */
export class ReplyDeparture {
  private task: (() => Promise<boolean>) | null = null;
  private checkpointTask: (() => Promise<boolean>) | null = null;
  private checkpointPending: Promise<boolean> | null = null;
  private pending: Promise<boolean> | null = null;
  private transition = 0;

  get saving() { return this.pending !== null; }

  register(task: () => Promise<boolean>, checkpoint?: () => Promise<boolean>) {
    this.task = task;
    this.checkpointTask = checkpoint || null;
    return () => { if (this.task === task) { this.task = null; this.checkpointTask = null; } };
  }

  /** Suspension saves state without cancelling the Queue executor/subscriber. */
  checkpoint(): Promise<boolean> | null {
    if (!this.checkpointTask) return null;
    if (!this.checkpointPending) {
      this.checkpointPending = Promise.resolve().then(this.checkpointTask).catch(() => false);
      const pending = this.checkpointPending;
      void pending.finally(() => { if (this.checkpointPending === pending) this.checkpointPending = null; });
    }
    return this.checkpointPending;
  }

  /** Null keeps idle transitions synchronous. Only the latest navigation wins. */
  beforeLeave(): Promise<boolean> | null {
    const transition = ++this.transition;
    if (!this.task && !this.pending) return null;
    if (!this.pending) {
      const task = this.task!;
      this.pending = Promise.resolve().then(task).catch(() => false);
      const pending = this.pending;
      void pending.finally(() => { if (this.pending === pending) this.pending = null; });
    }
    return this.pending.then(saved => saved && this.transition === transition);
  }
}

/** Passive best-effort checkpoint. Admission metadata was saved before network. */
export function checkpointReplyOnHide(departure: ReplyDeparture): () => void {
  const hidden = () => { if (document.visibilityState === "hidden") void departure.checkpoint(); };
  const pagehide = () => { void departure.checkpoint(); };
  document.addEventListener("visibilitychange", hidden);
  window.addEventListener("pagehide", pagehide);
  return () => {
    document.removeEventListener("visibilitychange", hidden);
    window.removeEventListener("pagehide", pagehide);
  };
}
