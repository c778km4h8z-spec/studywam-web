import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { featureRequest } from "../community/request.ts";
import { memoryReviewCopy as copy } from "../copy/memoryReview.ts";
import type { LearningProposal } from "../../shared/learningProposals.ts";
/** Mounted with an account key: unmount aborts reads and answers, preventing late cross-account UI updates. */
export default function LearningProposals({ onAccepted }: { onAccepted: () => Promise<void> }) {
  const { accessToken, refreshSession } = useAuth();
  const [proposals, setProposals] = useState<LearningProposal[]>([]), [error, setError] = useState(false), [busy, setBusy] = useState("");
  const [attempt, setAttempt] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController(); controllerRef.current = controller;
    return () => { controller.abort(); if (controllerRef.current === controller) controllerRef.current = null; };
  }, []);
  useEffect(() => {
    const read = new AbortController(); setError(false);
    if (accessToken) void featureRequest("memory-review", { action: "list" }, { accessToken, getSession: refreshSession, signal: read.signal })
      .then(data => { if (!read.signal.aborted) setProposals(Array.isArray(data.proposals) ? data.proposals : []); })
      .catch(() => { if (!read.signal.aborted) setError(true); });
    return () => read.abort();
  }, [accessToken, refreshSession, attempt]);
  async function answer(id: string, accept: boolean) {
    const controller = controllerRef.current;
    if (!accessToken || busy || !controller || controller.signal.aborted) return;
    setBusy(id); setError(false);
    try {
      await featureRequest("memory-review", { action: "answer", id, accept }, { accessToken, getSession: refreshSession, signal: controller.signal });
      if (controller.signal.aborted) return;
      setProposals(rows => rows.filter(row => row.id !== id));
      if (accept) await onAccepted();
    } catch { if (!controller.signal.aborted) setError(true); }
    finally { if (!controller.signal.aborted) setBusy(""); }
  }
  if (!proposals.length && !error) return null;
  return <section className="msc-memory-proposals" aria-label={copy.title}>
    <h2>{copy.title}</h2><p>{copy.intro}</p>
    {proposals.map(proposal => <article className="msc-memory-proposal" key={proposal.id}>
      <p>{proposal.content}</p><p><strong>{copy.reason}</strong> {proposal.reason}</p>
      <button type="button" className="msc-btn msc-btn-primary" disabled={Boolean(busy)} onClick={() => void answer(proposal.id, true)}>{busy === proposal.id ? copy.busy : copy.accept}</button>{" "}
      <button type="button" className="msc-btn msc-btn-ghost" disabled={Boolean(busy)} onClick={() => void answer(proposal.id, false)}>{copy.reject}</button>
    </article>)}
    {error && <p role="alert">{copy.failed} <button type="button" className="msc-btn msc-btn-ghost" onClick={() => setAttempt(n => n + 1)}>{copy.retry}</button></p>}
  </section>;
}
