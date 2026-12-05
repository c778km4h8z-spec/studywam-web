import { memoryCopy } from "../copy/memory.ts";
import { actorBoundSession } from "../auth/actorBoundSession.ts";
import { useState, useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { pathForTab } from "../navigation.ts";
import type { TeammateClassroom, TeammateMessage } from "../../shared/teammates.ts";
import { MEMORY_CONTENT_MAX_CHARS } from "../../shared/learningMemory.ts";
import useLearningMemories from "../memory/useLearningMemories.ts";
import { useAuth } from "../auth/AuthContext.tsx";
import { teammatesCopy as copy } from "../copy/teammates.ts";
import { isAuthoredClassroomQuote } from "./classroomRuntime.ts";
/** Saved words remain evidence, while later corrections change memory content.
 * The existing service enforces plan limits, fingerprints, sensitive data and deletion. */
export default function TeammateMemory({ ownerId, sessionId, room }: { ownerId: string; sessionId: string; room: TeammateClassroom | null }) {
  const { accessToken, refreshSession, user } = useAuth();
  const actor = useRef(user?.id); actor.current = user?.id;
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const current = () => mounted.current && actor.current === ownerId;
  const bound = actorBoundSession(ownerId, refreshSession, current);
  const { state, addQuoted } = useLearningMemories(accessToken ? { accessToken, getSession: bound } : null);
  const [source, setSource] = useState<TeammateMessage | null>(null), [words, setWords] = useState("");
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const writable = state.status === "ready" && state.writable;
  const save = async () => {
    if (busy || !source || !words.trim()) return;
    setBusy(true); setNotice("");
    try {
      const quoted = await isAuthoredClassroomQuote({ ownerId, sessionId }, source.id, words.trim());
      if (!current()) return;
      if (!quoted) throw new Error(copy.staleQuote);
      await addQuoted(words.trim(), { sessionId, messageId: source.id });
      if (!current()) return;
      setSource(null); setWords(""); setNotice(copy.remembered);
    } catch (cause) { if (current()) setNotice((cause as Error).message || copy.failed); }
    finally { if (current()) setBusy(false); }
  };
  return <details className="msc-teammates-memory"><summary>{copy.memory}</summary>
    <p>{copy.memoryHint}</p>
    {state.status === "ready" && !state.writable && <p>{memoryCopy.planDowngraded}</p>}
    {state.status === "ready" ? <>
      {room?.messages.filter(m => m.role === "user" && m.authored !== false).slice(-5).map(message => <button type="button" className="msc-btn msc-btn-text msc-teammates-remember" key={message.id} disabled={!writable || busy}
        onClick={() => { setSource(message); setWords(message.text.slice(0, MEMORY_CONTENT_MAX_CHARS)); setNotice(""); }}>
        {copy.rememberWords(message.text.slice(0, 50))}
      </button>)}
      {source && <div className="msc-teammates-memory-form"><label htmlFor="teammate-memory-words">{copy.exactWords}</label>
        <textarea id="teammate-memory-words" className="msc-textarea" value={words} maxLength={MEMORY_CONTENT_MAX_CHARS} onChange={event => setWords(event.target.value)} />
        <button type="button" className="msc-btn msc-btn-secondary" disabled={busy || !words.trim() || !source.text.includes(words.trim())} onClick={() => void save()}>{copy.remember}</button>
        <button type="button" className="msc-btn msc-btn-text" disabled={busy} onClick={() => setSource(null)}>{copy.cancel}</button>
      </div>}
      <Link className="msc-btn msc-btn-text" to={pathForTab("memory")}>{copy.manageMemory}</Link>
    </> : <p>{state.status === "error" ? state.message : copy.memoryUnavailable}</p>}
    {notice && <p role="status">{notice}</p>}
  </details>;
}
