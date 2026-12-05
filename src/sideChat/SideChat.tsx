import { useEffect, useRef, useState } from "react";
import { useOptionalAuth } from "../auth/AuthContext.tsx";
import { SIDE_QUESTION_CHARS, type SideSnapshot } from "../../shared/sideChat.ts";
import { sideSnapshotFromConversation } from "./snapshot.ts";
import type { ConversationMessage } from "../solve/conversationParts.tsx";
import type { MathTextComponent } from "../ui/WorkingLineTranscript.tsx";
import { SideChatController, requestSideChat, sideChatSessionGetter, type SideChatState } from "./client.ts";
import { sideChatCopy as copy } from "../copy/sideChat.ts";
import { onSideQuestion } from "./sideQuestion.ts";
import "./sideChat.css";

function Panel({ snapshot, MathText, onClose, initialDraft = "" }: { snapshot: SideSnapshot; MathText?: MathTextComponent; onClose: () => void; initialDraft?: string }) {
  const auth = useOptionalAuth();
  const [state, setState] = useState<SideChatState>({ snapshot, pairs: [], question: "", busy: false, error: "" });
  const [draft, setDraft] = useState(initialDraft);
  const controllerRef = useRef<SideChatController>();
  if (!controllerRef.current) controllerRef.current = new SideChatController(snapshot, setState);
  // Recreate in the effect so StrictMode's setup/cleanup/setup never leaves a disposed controller.
  useEffect(() => { const active = new SideChatController(snapshot, setState); controllerRef.current = active; return () => active.dispose(); }, [snapshot]);
  const send = (question = draft) => {
    if (!auth?.accessToken) return;
    void controllerRef.current?.ask(question, async (input, signal) => {
      const answer = await requestSideChat(input, { accessToken: auth.accessToken, getSession: sideChatSessionGetter(auth.user?.id || "", auth.refreshSession), signal });
      if (!signal.aborted) setDraft("");
      return answer;
    });
  };
  const text = (value: string) => MathText ? <MathText text={value} /> : <span>{value}</span>;
  return <aside className="msc-side-chat" aria-label={copy.title}>
    <div className="msc-side-chat-heading"><h2>{copy.title}</h2><button type="button" className="msc-btn msc-btn-ghost" onClick={onClose}>{copy.close}</button></div>
    <p className="msc-side-chat-note">{copy.note}</p>
    <p className="msc-side-chat-note">{snapshot.omitted ? copy.omitted(snapshot.omitted) : copy.textOnly}</p>
    <div className="msc-side-chat-transcript" aria-live="polite">
      {state.pairs.map((pair, index) => <div key={index}><p><strong>{copy.student}</strong></p>{text(pair.question)}<p><strong>{copy.teacher}</strong></p>{text(pair.answer)}</div>)}
      {state.question && <div><p><strong>{copy.student}</strong></p>{text(state.question)}</div>}
      {state.busy && <p role="status">{copy.busy}</p>}
      {state.error && <p role="alert">{state.error}</p>}
    </div>
    <form onSubmit={event => { event.preventDefault(); send(); }}>
      <textarea autoFocus aria-label={copy.question} placeholder={copy.placeholder} value={draft} onChange={event => setDraft(event.target.value)} maxLength={SIDE_QUESTION_CHARS} disabled={state.busy} />
      <div className="msc-side-chat-actions">
        {state.busy ? <button type="button" className="msc-btn" onClick={() => controllerRef.current?.stop()}>{copy.stop}</button> : <button type="submit" className="msc-btn" disabled={!draft.trim() || !auth?.accessToken}>{copy.send}</button>}
        {!state.busy && state.error && state.question && <button type="button" className="msc-btn" onClick={() => send(state.question)}>{copy.retry}</button>}
      </div>
    </form>
  </aside>;
}
function SessionSideChat({ conversation, MathText, aiBusy, entryInMenu = false }: { conversation: ConversationMessage[]; MathText?: MathTextComponent; aiBusy?: boolean; entryInMenu?: boolean }) {
  const [snapshot, setSnapshot] = useState<SideSnapshot | null>(null);
  const [initialDraft, setInitialDraft] = useState("");
  const open = () => {
    setInitialDraft("");
    setSnapshot(sideSnapshotFromConversation(conversation, aiBusy));
  };
  // 「这处为什么？」：带着问题打开旁支（问题先放进输入框，学生确认后再发）。
  const latest = useRef({ conversation, aiBusy });
  latest.current = { conversation, aiBusy };
  useEffect(() => onSideQuestion(question => {
    setInitialDraft(question);
    setSnapshot(sideSnapshotFromConversation(latest.current.conversation, latest.current.aiBusy));
  }), []);
  // With the teacher's "…" menu present the entry lives there (it asks through onSideQuestion), so no row of its own; the panel
  // still opens here, as a bottom sheet on phones (sideChat.css).
  if (entryInMenu && !snapshot) return null;
  return <div className={`msc-side-chat-entry${snapshot ? " is-open" : ""}`}>
    {!snapshot && <button type="button" className="msc-btn msc-btn-ghost" onClick={open}>{copy.open}</button>}
    {snapshot && (snapshot.messages.length ? <Panel key={initialDraft} snapshot={snapshot} MathText={MathText} initialDraft={initialDraft} onClose={() => setSnapshot(null)} /> : <><p role="status">{copy.empty}</p><button type="button" className="msc-btn" onClick={() => setSnapshot(null)}>{copy.close}</button></>)}
  </div>;
}
export default function SideChat({ sessionId, conversation, MathText, aiBusy, entryInMenu = false }: { sessionId: string; conversation: ConversationMessage[]; MathText?: MathTextComponent; aiBusy?: boolean; entryInMenu?: boolean }) {
  const auth = useOptionalAuth();
  // A keyed subtree hides old private text in the same render as an owner/session change, and cleans up its flight.
  if (!auth?.user?.id || !auth.accessToken || !sessionId || !conversation.length) return null;
  return <SessionSideChat key={JSON.stringify([auth.user.id, sessionId])} conversation={conversation} MathText={MathText} aiBusy={aiBusy} entryInMenu={entryInMenu} />;
}
