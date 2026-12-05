import { createContext, useContext, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import ActionMenu from "../ui/ActionMenu.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import { replyQuoteCopy as copy } from "../copy/replyQuote.ts";
import { readReplyQuoteSelection, sentenceChoices } from "./dom.ts";
import type { ReplyQuoteContextValue, ReplyQuoteDraft } from "./useReplyQuote.ts";
import "./replyQuote.css";

const QuoteContext = createContext<ReplyQuoteContextValue | null>(null);
export const ReplyQuoteProvider = QuoteContext.Provider;

function selectionPosition(): CSSProperties {
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const rect = range && typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
  if (!rect || window.innerWidth <= 640) return { left: 16, bottom: "calc(90px + env(safe-area-inset-bottom, 0px))" };
  return {
    left: Math.max(12, Math.min(window.innerWidth - 220, rect.left)),
    top: Math.max(12, Math.min(window.innerHeight - 58, rect.bottom + 8)),
  };
}

export function ReplyQuoteBody({ messageId, children, showMenu = true }: { messageId?: string; children: ReactNode; showMenu?: boolean }) {
  const context = useContext(QuoteContext);
  const source = messageId ? context?.getSource(messageId) : null;
  if (!context?.enabled || !messageId || !source) return <>{children}</>;
  return <ActiveReplyQuoteBody context={context} messageId={messageId} showMenu={showMenu}>{children}</ActiveReplyQuoteBody>;
}

function ActiveReplyQuoteBody({ context, messageId, showMenu, children }: {
  context: ReplyQuoteContextValue; messageId: string; showMenu: boolean; children: ReactNode;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const candidate = context.candidate?.body === bodyRef.current ? context.candidate : null;

  useEffect(() => {
    const body = bodyRef.current;
    if (body) return context.registerBody(body, messageId);
  }, [context.registerBody, messageId]);

  return <div className="msc-reply-quote-region">
    <div ref={bodyRef} data-reply-quote-body={messageId}>{children}</div>
    {showMenu ? <ReplyQuoteActions messageId={messageId} /> : null}
    {candidate && !context.busy && typeof document !== "undefined" ? createPortal(<button
      type="button"
      className="msc-btn msc-reply-quote-selection-button"
      data-reply-quote-ui="true"
      style={selectionPosition()}
      onPointerDown={event => event.preventDefault()}
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        const selected = candidate.body.isConnected ? readReplyQuoteSelection(document.getSelection(), candidate.body) : null;
        if (selected?.kind === "valid" && selected.text === candidate.text) {
          context.accept(messageId, candidate.text, candidate.sourceVersion, JSON.stringify([candidate.ownerId, candidate.sessionId]));
        } else { context.clearCandidate(); context.report("stale"); }
      }}
    >{copy.selectionAction}</button>, document.body) : null}
  </div>;
}

export function ReplyQuoteActions({ messageId }: { messageId?: string }) {
  const context = useContext(QuoteContext);
  const source = messageId ? context?.getSource(messageId) : null;
  if (!context?.enabled || !messageId || !source) return null;
  return <ActiveReplyQuoteActions context={context} messageId={messageId} sourceVersion={source.sourceVersion} />;
}

type SentenceChoice = { body: HTMLElement; text: string };

function ActiveReplyQuoteActions({ context, messageId, sourceVersion }: {
  context: ReplyQuoteContextValue; messageId: string; sourceVersion: string;
}) {
  const regionRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const [sentences, setSentences] = useState<SentenceChoice[] | null>(null);
  const pendingSentence = useRef<SentenceChoice & { version: string; identity: string } | null>(null);
  const sentenceVersion = useRef(sourceVersion);
  const sentenceIdentity = useRef(context.identityKey);
  const titleId = `reply-quote-sentences-${useId().replace(/:/g, "")}`;
  const dialogRef = useModalFocus<HTMLDivElement>(sentences !== null, () => setSentences(null), { returnFocus: triggerRef, preventScroll: true });
  useEffect(() => {
    setSentences(null);
    pendingSentence.current = null;
  }, [context.identityKey, sourceVersion, context.busy]);
  useEffect(() => {
    if (sentences !== null || !pendingSentence.current) return;
    const pending = pendingSentence.current;
    pendingSentence.current = null;
    if (pending.body.isConnected && context.getBodies(messageId).includes(pending.body) && sentenceChoices(pending.body).includes(pending.text)) {
      context.accept(messageId, pending.text, pending.version, pending.identity);
    } else context.report("stale");
  }, [sentences, context.accept, context.getBodies, context.report, messageId]);

  const openSentences = () => {
    if (context.busy) return;
    context.clearCandidate();
    triggerRef.current = regionRef.current?.querySelector<HTMLElement>(".msc-reply-quote-menu-trigger") || null;
    sentenceVersion.current = sourceVersion;
    sentenceIdentity.current = context.identityKey;
    setSentences(context.getBodies(messageId).flatMap(body => sentenceChoices(body).map(text => ({ body, text }))));
  };

  return <div ref={regionRef} className="msc-reply-quote-tools" data-reply-quote-ui="true">
      <ActionMenu
        triggerAriaLabel={copy.replyActions}
        menuAriaLabel={copy.replyActions}
        triggerClassName="msc-reply-quote-menu-trigger"
        items={[{ id: "quote-sentence", label: copy.quoteSentence, disabled: context.busy, onSelect: openSentences }]}
      />
    {sentences !== null && sentenceVersion.current === sourceVersion && sentenceIdentity.current === context.identityKey && !context.busy && typeof document !== "undefined" ? createPortal(
      <div className="msc-reply-quote-sentence-layer" data-reply-quote-ui="true">
        <button type="button" className="msc-reply-quote-sentence-backdrop" tabIndex={-1} aria-label={copy.cancel} onClick={() => setSentences(null)} />
        <div ref={dialogRef} className="msc-reply-quote-sentences" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
          <h3 id={titleId}>{copy.sentenceTitle}</h3>
          <p className="msc-meta">{copy.sentenceHelp}</p>
          {sentences.length ? <ol className="msc-reply-quote-sentence-list">
            {sentences.map((sentence, index) => <li key={index}><button type="button" className="msc-reply-quote-sentence" onClick={() => {
              pendingSentence.current = { ...sentence, version: sentenceVersion.current, identity: sentenceIdentity.current };
              setSentences(null);
            }}>{sentence.text}</button></li>)}
          </ol> : <p className="msc-meta">{copy.noSentences}</p>}
          <button type="button" className="msc-btn msc-btn-ghost msc-reply-quote-sentence-cancel" onClick={() => setSentences(null)}>{copy.cancel}</button>
        </div>
      </div>, document.body,
    ) : null}
  </div>;
}

export function ReplyQuotePreview({ quote, onRemove, status }: { quote: ReplyQuoteDraft | null; onRemove: () => void; status: string }) {
  return <>
    {quote ? <section className="msc-reply-quote-preview" aria-label={copy.preview}>
      <div className="msc-reply-quote-preview-head"><span>{copy.source(quote.ordinal)}</span>
        <button type="button" className="msc-btn msc-btn-icon msc-reply-quote-remove" aria-label={copy.remove} onClick={onRemove}><X size={16} aria-hidden="true" /></button>
      </div>
      <blockquote className="msc-reply-quote-text">{quote.text}</blockquote>
    </section> : null}
    {status ? <p className="msc-reply-quote-status msc-meta" role="status" aria-live="polite">{status}</p> : null}
  </>;
}
