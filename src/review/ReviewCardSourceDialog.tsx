import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StoredHistorySession } from "../history/runtimeTypes.ts";
import { cleanHistorySessionText } from "../history/historyText.ts";
import { getWrongBookImage } from "../localStudyStorage.ts";
import MathText from "../ui/MathText.tsx";
import StoredImageGallery, { type StoredImageStatus } from "../ui/StoredImageGallery.tsx";
import WorkingLineTranscript, { type TranscriptImageRenderer } from "../ui/WorkingLineTranscript.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import NotebookOverlay from "../notebooks/NotebookOverlay.tsx";
import { MotionLayer } from "../ui/Presence.tsx";
import { CONVERSATION_ANCHOR_ATTRIBUTE } from "../ui/conversationScroll.ts";
import { reviewCardSourceCopy as copy } from "../copy/reviewCardSource.ts";
import { reviewCardSourceFocus, reviewCardSourceMode, type ReviewCardSourceResult } from "./reviewCardSource.ts";
import "./reviewCardSource.css";

function SourceImages({ ownerId, imageIds, label }: { ownerId: string; imageIds?: string[]; label: string }) {
  const [status, setStatus] = useState<StoredImageStatus>("unused");
  return <>
    <StoredImageGallery imageIds={imageIds} label={label} loadImage={async id => {
      const image = await getWrongBookImage(ownerId, id);
      return image?.blob ? { blob: image.blob } : null;
    }} onStatusChange={setStatus} />
    {status === "missing" && <p className="msc-review-source-image-note" role="status">{copy.imagesMissing}</p>}
    {status === "loading" && <p className="msc-review-source-image-note" role="status">{copy.imagesLoading}</p>}
  </>;
}

function sourceStatus(source: ReviewCardSourceResult): string {
  if (source.status === "unlinked") return copy.unlinked;
  if (source.status === "missing") return copy.missing;
  if (source.status === "summary") return copy.summary;
  if (source.targetMissing) return copy.targetMissing;
  if (!source.messageId) return copy.noTarget;
  if (source.targetKind === "stuck") return copy.locatedStuck;
  if (source.targetKind === "stopped") return copy.locatedStopped;
  if (source.targetKind === "break") return copy.locatedBreak;
  return copy.locatedSource;
}

/** Read-only inspection: this surface never resumes a session or writes a review result. */
export default function ReviewCardSourceDialog({ source, ownerId, onClose }: {
  source: ReviewCardSourceResult;
  ownerId: string;
  onClose: () => void;
}) {
  const openedOwner = useRef(ownerId);
  const ownerMatches = openedOwner.current === ownerId
    && (!source.session?.ownerId || source.session.ownerId === ownerId);
  const closeFromKeyboard = () => {
    if (document.querySelector(".msc-image-lightbox [role=dialog]")) return;
    onClose();
  };
  const dialogRef = useModalFocus<HTMLDivElement>(ownerMatches, closeFromKeyboard, { preventScroll: true });
  const scrollRef = useRef<HTMLDivElement>(null);
  const focus = useMemo(() => reviewCardSourceFocus(source), [source]);
  const session = useMemo(() => {
    if (!source.session) return undefined;
    const messages = (Array.isArray(source.session.messages) ? source.session.messages : []).filter(value => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const role = (value as { role?: unknown }).role;
      return role === "user" || role === "assistant";
    });
    return cleanHistorySessionText({ ...source.session, messages });
  }, [source.session]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!ownerMatches) closeRef.current();
  }, [ownerMatches]);

  useLayoutEffect(() => {
    if (!ownerMatches || !focus || !source.messageId) return;
    const root = scrollRef.current;
    if (!root) return;
    let frame = 0;
    let positioned = false;
    let reading = false;
    const observer = new window.MutationObserver(() => { if (!positioned) locate(); });
    const resize = typeof window.ResizeObserver === "function" ? new window.ResizeObserver(() => locate(true)) : null;
    const locate = (layoutChanged = false) => {
      if (reading) return;
      const turn = Array.from(root.querySelectorAll<HTMLElement>(`[${CONVERSATION_ANCHOR_ATTRIBUTE}]`))
        .find(node => node.getAttribute(CONVERSATION_ANCHOR_ATTRIBUTE) === focus.id);
      const target = focus.role === "assistant"
        ? Array.from(turn?.querySelectorAll<HTMLElement>("[data-study-message-id]") ?? [])
          .find(node => node.getAttribute("data-study-message-id") === source.messageId)
        : turn?.querySelector<HTMLElement>(".msc-line-answer, .msc-line-problem, .msc-line-chat-ask");
      if (!target || positioned && !layoutChanged) return;
      positioned = true;
      observer.disconnect();
      target.classList.add("msc-review-source-target");
      target.setAttribute("data-review-source-message-id", source.messageId!);
      const top = target.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
      root.scrollTo({ top: Math.max(0, top - 16), behavior: "auto" });
    };
    const stopFollowing = () => { reading = true; observer.disconnect(); resize?.disconnect(); };
    const imageLoaded = () => locate(true);
    // The transcript may expand old turns in a later effect. Follow that DOM
    // change once, rather than falsely reporting a successful first-frame jump.
    observer.observe(root, { childList: true, subtree: true });
    const content = root.querySelector(".msc-working-line");
    if (content) resize?.observe(content);
    root.addEventListener("load", imageLoaded, true);
    for (const event of ["pointerdown", "wheel", "keydown"]) root.addEventListener(event, stopFollowing, { passive: true });
    frame = requestAnimationFrame(() => locate());
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      resize?.disconnect();
      root.removeEventListener("load", imageLoaded, true);
      for (const event of ["pointerdown", "wheel", "keydown"]) root.removeEventListener(event, stopFollowing);
      root.querySelectorAll<HTMLElement>(".msc-review-source-target").forEach(node => {
        node.classList.remove("msc-review-source-target");
        node.removeAttribute("data-review-source-message-id");
      });
    };
  }, [focus, source.messageId, ownerMatches]);

  const imageOwnerId = openedOwner.current;
  const renderImages = useCallback<TranscriptImageRenderer>((message, label) => <SourceImages
    key={`${imageOwnerId}:${message.id || message.imageIds?.join("|")}`}
    ownerId={imageOwnerId} imageIds={message.imageIds} label={label} />, [imageOwnerId]);
  if (!ownerMatches) return null;
  return <NotebookOverlay><MotionLayer className="msc-review-source-layer" role="presentation">
    <button type="button" className="msc-review-source-backdrop" aria-label={copy.close} tabIndex={-1} onClick={onClose} />
    <div ref={dialogRef} className="msc-review-source-dialog" role="dialog" aria-modal="true" tabIndex={-1} aria-labelledby="review-source-title">
    <header><h2 id="review-source-title">{copy.title}</h2><button type="button" className="msc-btn msc-btn-ghost" onClick={onClose}>{copy.close}</button></header>
    <p className="msc-review-source-note">{copy.readOnly}</p>
    <p className="msc-review-source-status" role="status">{sourceStatus(source)}</p>
    {session && <h3><MathText text={session.title || copy.untitled} /></h3>}
    {source.status === "available" && session && <div ref={scrollRef} className="msc-conversation-scroll msc-review-source-scroll">
      <WorkingLineTranscript messages={session.messages} sessionId={session.id} mode={reviewCardSourceMode(session as StoredHistorySession)}
        MathText={MathText} renderImages={renderImages} focusTurn={focus ? { id: focus.id, request: 1 } : undefined} />
    </div>}
    </div>
  </MotionLayer></NotebookOverlay>;
}
