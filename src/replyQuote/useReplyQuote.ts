import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { selectedReplyEnabled } from "../../shared/runtimeFlags.ts";
import { formatQuotedReply, type QuotedReplyReference } from "../../shared/quotedReply.ts";
import { replyQuoteCopy as copy } from "../copy/replyQuote.ts";
import { getLocale } from "../i18n/locale.ts";
import { MAX_REPLY_QUOTE_LENGTH, readReplyQuoteSelection } from "./dom.ts";

export type ReplyQuoteDraft = QuotedReplyReference & { ownerId: string; sourceVersion: string };
export type ReplyQuoteSource = { messageId: string; ordinal: number; sourceVersion: string };
export type ReplyQuoteCandidate = ReplyQuoteDraft & { body: HTMLElement };
export type ReplyQuoteContextValue = {
  enabled: boolean;
  busy: boolean;
  identityKey: string;
  candidate: ReplyQuoteCandidate | null;
  getSource: (messageId: string) => ReplyQuoteSource | null;
  getBodies: (messageId: string) => HTMLElement[];
  registerBody: (body: HTMLElement, messageId: string) => () => void;
  accept: (messageId: string, text: string, expectedVersion?: string, expectedIdentityKey?: string) => boolean;
  report: (reason: "unsupported" | "cross-body" | "too-long" | "stale") => void;
  clearCandidate: () => void;
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

function versionFor(source: Record<string, unknown>): string | null {
  const text = source.displayText ?? source.text ?? source.content;
  if (typeof text !== "string" || !text.trim()) return null;
  try {
    return JSON.stringify([text, typeof source.revision === "string" ? source.revision : "", source.generationStatus === "incomplete", source.diagrams ?? null, source.hasInlineDiagram === true]);
  } catch { return null; }
}

/** IDs must identify one actual assistant message, including against user IDs. */
export function replyQuoteSource(messages: readonly unknown[], messageId: string): ReplyQuoteSource | null {
  if (!messageId.trim()) return null;
  const matching = messages.map(record).filter(message => message && message.id === messageId);
  if (matching.length !== 1 || matching[0]?.role !== "assistant") return null;
  const source = matching[0];
  const sourceVersion = versionFor(source);
  if (sourceVersion === null) return null;
  const ordinal = messages.slice(0, messages.indexOf(source) + 1).filter(value => record(value)?.role === "assistant").length;
  return {
    messageId,
    ordinal,
    sourceVersion,
  };
}

type ReplyQuoteOptions = {
  ownerId: string;
  sessionId: string;
  messages: unknown[];
  busy: boolean;
  onPrepare?: () => void;
};

export function useReplyQuote(options: ReplyQuoteOptions) {
  const enabled = selectedReplyEnabled(import.meta.env);
  const [quote, setQuote] = useState<ReplyQuoteDraft | null>(null);
  const [candidate, setCandidate] = useState<ReplyQuoteCandidate | null>(null);
  const [status, setStatus] = useState("");
  const latest = useRef(options);
  latest.current = options;
  const quoteRef = useRef(quote);
  quoteRef.current = quote;
  const bodies = useRef(new Map<HTMLElement, string>());
  const identityKey = JSON.stringify([options.ownerId, options.sessionId]);
  const sourceKey = JSON.stringify(options.messages.map(value => {
    const message = record(value);
    return message ? [typeof message.id === "string" ? message.id : "", message.role === "assistant" ? "assistant" : "user", versionFor(message)] : null;
  }));
  const getSource = useCallback((messageId: string) => {
    const current = latest.current;
    if (!enabled || !current.ownerId || !current.sessionId) return null;
    return replyQuoteSource(current.messages, messageId);
  }, [enabled]);
  const clearCandidate = useCallback(() => setCandidate(null), []);
  const report = useCallback((reason: "unsupported" | "cross-body" | "too-long" | "stale") => {
    setStatus(reason === "too-long" ? copy.tooLong : reason === "stale" ? copy.stale : copy.unsupported);
  }, []);
  const validDraft = useCallback((draft: ReplyQuoteDraft) => {
    const current = latest.current;
    const source = getSource(draft.messageId);
    return draft.ownerId === current.ownerId && draft.sessionId === current.sessionId
      && source?.sourceVersion === draft.sourceVersion && source?.ordinal === draft.ordinal;
  }, [getSource]);

  const registerBody = useCallback((body: HTMLElement, messageId: string) => {
    bodies.current.set(body, messageId);
    return () => {
      bodies.current.delete(body);
      setCandidate(current => current?.body === body ? null : current);
    };
  }, []);
  const getBodies = useCallback((messageId: string) => {
    if (!getSource(messageId)) return [];
    return Array.from(bodies.current.entries())
      .filter(([body, id]) => id === messageId && body.isConnected)
      .map(([body]) => body)
      .sort((first, second) => first === second ? 0 : first.compareDocumentPosition(second) & 4 ? -1 : 1);
  }, [getSource]);

  const accept = useCallback((messageId: string, text: string, expectedVersion?: string, expectedIdentityKey?: string) => {
    const current = latest.current;
    if (!enabled) return false;
    if (current.busy) { setStatus(copy.busy); return false; }
    if (expectedIdentityKey !== undefined && expectedIdentityKey !== JSON.stringify([current.ownerId, current.sessionId])) { report("stale"); return false; }
    const source = getSource(messageId);
    if (!source || (expectedVersion !== undefined && expectedVersion !== source.sourceVersion)) { report("stale"); return false; }
    if (!text.trim()) return false;
    if (text.length > MAX_REPLY_QUOTE_LENGTH) { report("too-long"); return false; }
    const draft = { ...source, ownerId: current.ownerId, sessionId: current.sessionId, text };
    quoteRef.current = draft;
    setQuote(draft);
    setCandidate(null);
    setStatus(copy.added);
    current.onPrepare?.();
    return true;
  }, [enabled, getSource, report]);

  useEffect(() => {
    if (!enabled) return;
    setCandidate(current => current && (!validDraft(current) || options.busy || !current.body.isConnected) ? null : current);
    const draft = quoteRef.current;
    if (draft && !validDraft(draft)) {
      quoteRef.current = null;
      setQuote(null);
      setStatus(draft.ownerId !== options.ownerId || draft.sessionId !== options.sessionId ? "" : copy.stale);
    }
  }, [enabled, identityKey, sourceKey, options.busy, validDraft]);

  useEffect(() => {
    if (!enabled || typeof document === "undefined") return;
    const onSelection = () => {
      if (latest.current.busy || document.visibilityState === "hidden") { clearCandidate(); return; }
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode) { clearCandidate(); return; }
      const body = Array.from(bodies.current.keys()).find(element => element.contains(selection.anchorNode))
        || Array.from(bodies.current.keys()).find(element => element.contains(selection.focusNode));
      if (!body || !body.isConnected) { clearCandidate(); return; }
      const result = readReplyQuoteSelection(selection, body);
      if (result.kind !== "valid") {
        clearCandidate();
        if (result.kind === "invalid") report(result.reason);
        return;
      }
      const source = getSource(bodies.current.get(body) || "");
      if (!source) { clearCandidate(); return; }
      const current = latest.current;
      setCandidate({ ...source, ownerId: current.ownerId, sessionId: current.sessionId, text: result.text, body });
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") clearCandidate(); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") clearCandidate(); };
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", clearCandidate, true);
    window.addEventListener("resize", clearCandidate);
    window.addEventListener("pagehide", clearCandidate);
    return () => {
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", clearCandidate, true);
      window.removeEventListener("resize", clearCandidate);
      window.removeEventListener("pagehide", clearCandidate);
    };
  }, [enabled, getSource, report, clearCandidate]);

  const remove = useCallback(() => {
    quoteRef.current = null;
    setQuote(null);
    setStatus(copy.removed);
  }, []);
  const didSend = useCallback(() => {
    quoteRef.current = null;
    setQuote(null);
    setCandidate(null);
    setStatus("");
  }, []);
  const prepareSend = useCallback((question: string): { displayText: string; reference: QuotedReplyReference } | null => {
    const draft = quoteRef.current;
    if (!draft || !enabled) return null;
    if (!validDraft(draft)) {
      quoteRef.current = null;
      setQuote(null);
      report("stale");
      return null;
    }
    if (latest.current.busy) { setStatus(copy.busy); return null; }
    if (!question.trim()) { setStatus(copy.questionRequired); return null; }
    const reference = { sessionId: draft.sessionId, messageId: draft.messageId, ordinal: draft.ordinal, text: draft.text };
    return { displayText: formatQuotedReply(reference, question.trim(), getLocale()), reference };
  }, [enabled, report, validDraft]);
  const visibleQuote = quote && validDraft(quote) ? quote : null;
  const visibleCandidate = candidate && !options.busy && candidate.body.isConnected && validDraft(candidate) ? candidate : null;
  const context = useMemo<ReplyQuoteContextValue>(() => ({
    enabled, busy: options.busy, identityKey, candidate: visibleCandidate, getSource, getBodies, registerBody, accept, report, clearCandidate,
  }), [enabled, options.busy, identityKey, visibleCandidate, getSource, getBodies, registerBody, accept, report, clearCandidate]);

  const visibleStatus = quote && (quote.ownerId !== options.ownerId || quote.sessionId !== options.sessionId) ? "" : status;
  return { enabled, quote: visibleQuote, context, remove, prepareSend, didSend, status: visibleStatus };
}
