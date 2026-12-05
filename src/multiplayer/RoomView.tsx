import { messageRowPropsEqual } from "../ui/messageRowEquality.ts";
import RoomCapSettings from "./RoomCapSettings.tsx";
import { roomOwnerCap } from "../../shared/multiplayerCaps.ts";
import { memo, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, Copy, Flag, ImagePlus, Loader2, Send, Share2, Shield, UserMinus, Users, X } from "lucide-react";
import { multiplayerCopy as copy } from "../copy/multiplayer.ts";
import { MULTIPLAYER_LIMITS, MULTIPLAYER_REPORT_REASONS, type MultiplayerReportReason, type RoomView as Room } from "../../shared/multiplayer.ts";
import { MULTIPLAYER_TEXT_MAX, type RoomMessage } from "../../shared/multiplayerProtocol.ts";
import { imageFilesFromClipboard } from "../images/pasteImages.ts";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import { insertMention, mentionOptions, mentionQuery } from "../teammates/mentionQuery.ts";
import SpeakerBadge from "../teammates/SpeakerBadge.tsx";
import BounceDots from "../ui/BounceDots.tsx";
import DiagramText from "../ui/DiagramText.tsx";
import MathText from "../ui/MathText.tsx";
import { IME_COMPOSING_CLASS, isSubmitEnter } from "../ui/imeKeyboard.ts";
import { useAutosizeTextarea } from "../ui/useAutosizeTextarea.ts";
import { useFollowLog } from "../ui/useFollowLog.ts";
import JumpToLatestButton from "../ui/JumpToLatestButton.tsx";
import VoiceInputButton from "../VoiceInputButton.tsx";
import { closeRoom, getRoom, leaveRoom, MultiplayerError, removeMember, reportMember, rotateInvite, setBlocked, type MultiplayerAuth } from "./multiplayerApi.ts";
import { hiddenMembers, setHidden } from "./hiddenMembers.ts";
import { inviteCopyText, shareInvite } from "./roomInvite.ts";
import type { RoomNotice } from "./roomState.ts";
import { lastRead, markRead, mentionsMember, roomMentionChoices, unreadMentionSeqs } from "./roomMentions.ts";
import { allQuiet, isQuiet, setAllQuiet, toggleQuiet } from "./roomQuiet.ts";
import RoomMessageImages from "./RoomMessageImages.tsx";
import ImageViewer from "../ui/ImageViewer.tsx";
import type { RoomImageCache } from "./roomImages.ts";
import { useRoomImageCache, useRoomImages } from "./useRoomImages.ts";
import { useRoom } from "./useRoom.ts";
import "./multiplayer.css";

const REASON_LABELS: Record<MultiplayerReportReason, string> = { harassment: copy.reasonHarassment, inappropriate: copy.reasonInappropriate, spam: copy.reasonSpam,
  personal_info: copy.reasonPersonalInfo, other: copy.reasonOther };
const errorText = (cause: unknown) => cause instanceof MultiplayerError && cause.message ? cause.message : copy.loadFailed;

/** One room: what everyone says (people and their teammates), the composer, and the members with what the learner may
 * do about them (the host: invite, remove, close; everyone: report, block, leave). */
export default function RoomView({ roomId, ownerId, auth, remember = true, onBack, onLeft }: { roomId: string; ownerId: string; auth: MultiplayerAuth; remember?: boolean; onBack: () => void; onLeft: () => void }) {
  const [room, setRoom] = useState<Room | null>(null), [error, setError] = useState(""), [panel, setPanel] = useState(false);
  const [hidden, setHiddenIds] = useState(() => hiddenMembers(ownerId)), [input, setInput] = useState(""), [imeComposing, setImeComposing] = useState(false);
  const [reporting, setReporting] = useState<{ userId?: string; name: string } | null>(null), [flash, setFlash] = useState("");
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const [caret, setCaret] = useState(0), [mentionClosed, setMentionClosed] = useState(-1), [mentionAt, setMentionAt] = useState(0);
  const [readSeq, setReadSeq] = useState(() => lastRead(ownerId, roomId));
  const { state, say, setQuiet, setCap, dismiss } = useRoom(roomId, ownerId, auth, { remember });
  const closed = state.status === "closed" || room?.status === "closed";
  const pics = useRoomImages(setError, `${ownerId}/${roomId}`, auth, roomId, !closed && state.status !== "removed"), { cache } = useRoomImageCache(auth, roomId, ownerId);
  const [uploading, setUploading] = useState(false), submitting = useRef(false);
  const inputRef = useAutosizeTextarea(input), log = useRef<HTMLDivElement | null>(null), sendGeneration = useRef(0);
  const scope = `${ownerId}/${roomId}`, activeScope = useRef(scope); activeScope.current = scope;
  useEffect(() => {
    sendGeneration.current++; submitting.current = false; setUploading(false); setInput(""); setError(""); setRoom(null);
    return () => { sendGeneration.current++; };
  }, [roomId, ownerId]);
  const reload = () => {
    const attempt = sendGeneration.current;
    return getRoom(auth, roomId).then(value => { if (activeScope.current === scope && attempt === sendGeneration.current) setRoom(value); })
      .catch(cause => { if (activeScope.current === scope && attempt === sendGeneration.current) setError(errorText(cause)); });
  };
  useEffect(() => { activeScope.current = scope; void reload(); return () => { if (activeScope.current === scope) activeScope.current = ""; }; }, [roomId, ownerId]);
  // The members drawer: Esc closes it, and focus moves onto its close button when it opens.
  useEffect(() => {
    if (!panel) return;
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setPanel(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel]);
  useEffect(() => { if (!flash) return; const timer = setTimeout(() => setFlash(""), 3000); return () => clearTimeout(timer); }, [flash]);
  // Someone joined or left: the member list follows the room's presence.
  useEffect(() => { if (room && state.online.some(id => !room.members.some(member => member.userId === id))) void reload(); }, [state.online.join(",")]);
  const { atBottom, jumpToLatest, setFollowing, onScroll } = useFollowLog(log, [state.messages.length, state.thinking?.speaker, Object.keys(state.sending).length, state.notices.filter(item => item.reason === "owner_cap").map(item => item.key).join(",")]);
  const host = room?.hostId === ownerId;
  const nameOfAi = (speaker: string) => speaker === "teacher" ? room?.teacher.name || copy.teacherTag
    : room?.members.flatMap(member => member.teammates).find(mate => mate.id === speaker)?.name || speaker;
  const hasAi = (speaker: string) => !!room && (speaker === "teacher" || room.members.some(member => member.teammates.some(mate => mate.id === speaker)));
  const me = room?.members.find(member => member.userId === ownerId);
  const myQuiet = state.quiet[ownerId] || [], myMateIds = me?.teammates.map(mate => mate.id) || [];
  // "@": the teacher, the teammates, then the other people, filtered by what follows the "@".
  const mention = mentionQuery(input, caret);
  const mentionChoices = room && mention && mention.start !== mentionClosed ? mentionOptions(roomMentionChoices(room, ownerId), mention.query) : [];
  const pickMention = (choice: { name: string }) => {
    if (!mention || uploading) return;
    const next = insertMention(input, mention.start, caret, choice.name);
    setInput(next.text.slice(0, MULTIPLAYER_TEXT_MAX)); setCaret(next.caret); setMentionAt(0);
    requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(next.caret, next.caret); } });
  };
  const trackCaret = (el: HTMLTextAreaElement) => setCaret(el.selectionStart ?? el.value.length);
  const redraw = useCallback((speaker: string) => {
    if (closed || state.status !== "open" || uploading || submitting.current) return;
    const request = copy.redrawRequest(nameOfAi(speaker));
    const next = input ? `${input}\n${request}` : request;
    if (next.length > MULTIPLAYER_TEXT_MAX) { setError(copy.errorLong); inputRef.current?.focus(); return; }
    setInput(next); setCaret(next.length); setMentionClosed(-1);
    requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.setSelectionRange(next.length, next.length); });
  }, [closed, state.status, uploading, room, input, inputRef]);
  // Messages that @ this learner after the last one they have read (kept on this device, per account and room).
  const unread = room ? unreadMentionSeqs(state.messages, ownerId, room.members, readSeq) : [];
  const jumpToMention = () => {
    const seq = unread[0];
    if (seq === undefined) return;
    setFollowing(false);
    log.current?.querySelector(`[data-seq="${seq}"]`)?.scrollIntoView({ block: "center" });
    setReadSeq(markRead(ownerId, roomId, seq));
  };
  const act = async (task: () => Promise<unknown>) => { setError(""); try { await task(); } catch (cause) { setError(errorText(cause)); } };
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = input.trim();
    if ((!text && !pics.images.length) || closed || state.status !== "open" || submitting.current || !pics.ready || text.length > MULTIPLAYER_TEXT_MAX) return;
    submitting.current = true; setUploading(true);
    // All IDs already exist. Submission synchronously enters useRoom's reconnect-safe pending queue.
    say(text, undefined, pics.images.map(image => image.imageId!));
    pics.clear();
    const attempt = sendGeneration.current;
    queueMicrotask(() => { if (attempt === sendGeneration.current) { submitting.current = false; setUploading(false); } });
    setInput(""); setFollowing(true);
    // Answering means the earlier mentions were seen.
    const latest = state.messages.reduce((top, message) => Math.max(top, message.seq), 0);
    if (latest) setReadSeq(markRead(ownerId, roomId, latest));
  };
  const leave = () => act(async () => {
    if (!window.confirm(host ? copy.confirmLeaveHost : copy.confirmLeave)) return;
    await leaveRoom(auth, roomId); onLeft();
  });
  const copyCode = (code: string) => void navigator.clipboard?.writeText(inviteCopyText(code)).then(() => setFlash(copy.copied)).catch(() => setFlash(copy.shareFailed));
  const share = async (code: string) => {
    const outcome = await shareInvite(navigator, { code, title: copy.shareTitle, message: copy.shareText(code) });
    if (outcome === "copied") setFlash(copy.linkCopied); else if (outcome === "failed") setFlash(copy.shareFailed);
  };
  const notice = (item: RoomNotice) => item.reason === "owner_cap" ? copy.capReached(nameOfAi(item.speaker || ""), room?.members.find(member => member.userId === item.ownerId)?.nickname || copy.capMember, item.perHour!)
    : item.reason === "ai_quota" ? copy.noticeQuota(nameOfAi(item.speaker || ""))
    : item.reason === "ai_pending" ? copy.noticePending(nameOfAi(item.speaker || ""))
    : item.reason === "ai_failed" ? copy.noticeFailed(nameOfAi(item.speaker || "")) : item.reason === "rate_limited" ? copy.errorRate
    : item.reason === "text_too_long" ? copy.errorLong : item.reason === "image_missing" ? copy.imageUploadFailed : item.reason === "room_log_full" ? copy.errorFull : item.reason === "room_closed" ? copy.errorClosed : copy.errorSend;
  if (state.status === "removed") return <section className="msc-teammates msc-room"><p className="msc-teammates-status" role="status">{copy.removedFromRoom}</p>
    <button type="button" className="msc-btn msc-btn-text" onClick={onLeft}>{copy.backToRooms}</button></section>;
  return <section className="msc-teammates msc-room" aria-labelledby="room-title">
    <header className="msc-mates-chat-head msc-room-head">
      <button type="button" className="msc-mates-back is-icon" aria-label={copy.backToRooms} title={copy.backToRooms} onClick={onBack}><ChevronLeft size={20} aria-hidden="true" /></button>
      <span className="msc-mates-pill"><Users size={16} aria-hidden="true" /><strong id="room-title">{room?.title || copy.title}</strong>
        {room && <small>{copy.people(room.members.length)} · {copy.online} {state.online.length}</small>}</span>
      <span className="msc-mates-chat-actions"><button type="button" className={`msc-btn msc-btn-ghost${panel ? " is-active" : ""}`} aria-expanded={panel} aria-controls="room-panel" onClick={() => setPanel(open => !open)}>{copy.members}</button></span>
    </header>
    {panel && room && <div className="msc-room-drawer">
      <button type="button" className="msc-room-scrim" tabIndex={-1} aria-label={copy.closePanel} onClick={() => setPanel(false)} />
      <aside id="room-panel" className="msc-teammates-more-panel msc-room-panel" role="dialog" aria-modal="true" aria-label={copy.members}>
      <div className="msc-room-panel-head"><strong>{copy.members}</strong>
        <button type="button" ref={closeButton} className="msc-btn msc-btn-ghost msc-room-panel-close" aria-label={copy.closePanel} title={copy.closePanel} onClick={() => setPanel(false)}><X size={18} aria-hidden="true" /></button></div>
      {flash && <p className="msc-teammates-status" role="status">{flash}</p>}
      <div className="msc-room-teacher">
        <span className="msc-room-member-name"><SpeakerBadge id="teacher" name={room.teacher.name} /><strong>{room.teacher.name}</strong><span className="msc-mates-tag">{copy.teacherRow}</span></span>
        <small className="msc-meta">{room.teacher.personality || copy.teacherNoPersonality}</small>
        <small className="msc-meta">{copy.teacherHint(room.teacher.name)}</small>
        {host ? <label className="msc-mates-check"><input type="checkbox" checked={isQuiet(myQuiet, "teacher")} onChange={() => setQuiet(toggleQuiet(myQuiet, "teacher"))} />{copy.quietTeacher}</label>
          : isQuiet(state.quiet[room.hostId] || [], "teacher") && <small className="msc-meta">{copy.quietTeacher}</small>}
        {host && <small className="msc-meta">{copy.quietTeacherHint}</small>}
      </div>
      {me && me.teammates.length > 0 && <div className="msc-room-quiet">
        <label className="msc-mates-check"><input type="checkbox" checked={allQuiet(myQuiet, myMateIds)} onChange={event => setQuiet(setAllQuiet(myQuiet, myMateIds, event.target.checked))} />{copy.quietMine}</label>
        <small className="msc-meta">{copy.quietMineHint}</small>
      </div>}
      {host && room.inviteCode && <div className="msc-room-invite">
        <strong>{copy.inviteCode(room.inviteCode)}</strong>
        <button type="button" className="msc-btn msc-btn-text" onClick={() => copyCode(room.inviteCode!)}><Copy size={15} aria-hidden="true" />{copy.copyCode}</button>
        <button type="button" className="msc-btn msc-btn-text" onClick={() => void share(room.inviteCode!)}><Share2 size={15} aria-hidden="true" />{copy.share}</button>
        <button type="button" className="msc-btn msc-btn-text" onClick={() => act(async () => { setRoom(await rotateInvite(auth, roomId)); setFlash(copy.codeRotated); })}>{copy.newCode}</button>
      </div>}
      <ul className="msc-room-members">
        {room.members.map(member => {
          const me = member.userId === ownerId, blocked = hidden.includes(member.userId);
          return <li key={member.userId}>
            <span className="msc-room-member-name"><strong>{member.nickname}{me && ` (${copy.you})`}</strong>
              {member.role === "host" && <span className="msc-mates-tag">{copy.hostTag}</span>}
              {state.online.includes(member.userId) && <span className="msc-room-online" aria-label={copy.online} title={copy.online} />}</span>
            {member.teammates.length > 0 && <span className="msc-room-mates" aria-label={copy.teammatesOf}>
              {member.teammates.map(mate => {
                const quiet = isQuiet(state.quiet[member.userId] || [], mate.id);
                return <span key={mate.id} className="msc-room-mate" title={mate.personality || mate.name}>
                  <SpeakerBadge id={mate.id} name={mate.name} gender={mate.gender} />{mate.name}
                  {me ? <button type="button" className={`msc-mates-tag${quiet ? " is-active" : ""}`} aria-pressed={quiet} title={quiet ? copy.quietMateOff(mate.name) : copy.quietMateOn(mate.name)}
                    aria-label={quiet ? copy.quietMateOff(mate.name) : copy.quietMateOn(mate.name)} onClick={() => setQuiet(toggleQuiet(myQuiet, mate.id))}>{copy.quietTag}</button>
                    : quiet && <small className="msc-mates-tag">{copy.quietTag}</small>}</span>;
              })}</span>}
            {me && <RoomCapSettings key={`${roomId}/${ownerId}`} value={roomOwnerCap(state.caps, ownerId)} disabled={closed || state.status !== "open"} host={host} onSave={setCap} />}
            {!me && <span className="msc-room-member-actions">
              <button type="button" className="msc-btn msc-btn-text" onClick={() => setReporting({ userId: member.userId, name: member.nickname })}><Flag size={14} aria-hidden="true" />{copy.report}</button>
              <button type="button" className="msc-btn msc-btn-text" onClick={() => act(async () => {
                if (!blocked && !window.confirm(copy.confirmBlock(member.nickname))) return;
                await setBlocked(auth, member.userId, !blocked);
                setHiddenIds(setHidden(ownerId, member.userId, !blocked));
                setFlash(blocked ? copy.memberUnblocked(member.nickname) : copy.memberBlocked(member.nickname));
              })}><Shield size={14} aria-hidden="true" />{blocked ? copy.unblock : copy.block}</button>
              {host && <button type="button" className="msc-btn msc-btn-text msc-mates-remove" onClick={() => act(async () => {
                if (!window.confirm(copy.confirmRemove(member.nickname))) return;
                setRoom(await removeMember(auth, roomId, member.userId));
                setFlash(copy.memberRemoved(member.nickname));
              })}><UserMinus size={14} aria-hidden="true" />{copy.remove}</button>}
            </span>}
          </li>;
        })}
      </ul>
      {reporting && <ReportForm name={reporting.name} onCancel={() => setReporting(null)} onSend={(reason, detail) => act(async () => {
        await reportMember(auth, { roomId, ...(reporting.userId ? { userId: reporting.userId } : {}), reason, ...(detail ? { detail } : {}) });
        setReporting(null); setFlash(copy.reported);
      })} />}
      <div className="msc-mates-editor-actions">
        <button type="button" className="msc-btn msc-btn-text" onClick={() => setReporting({ name: room.title })}><Flag size={14} aria-hidden="true" />{copy.reportRoom}</button>
        {host && !closed && <button type="button" className="msc-btn msc-btn-text" onClick={() => act(async () => { if (window.confirm(copy.confirmClose)) { setRoom(await closeRoom(auth, roomId)); setFlash(copy.roomClosedDone); } })}>{copy.close}</button>}
        <button type="button" className="msc-btn msc-btn-text msc-mates-remove" onClick={() => void leave()}>{copy.leave}</button>
      </div>
      <p className="msc-meta">{copy.safety}</p>
      {error && <p role="alert">{error}</p>}
      </aside>
    </div>}
    <div className="msc-teammates-log-wrap">
    <div className="msc-teammates-log" ref={log} role="log" aria-live="polite" onScroll={onScroll}>
      {state.messages.map(message => <Message key={message.seq} roomId={roomId} cache={cache} message={message} mine={message.kind === "human" && message.userId === ownerId}
        hidden={message.kind === "human" && hidden.includes(message.userId)}
        mentioned={message.kind === "human" && message.userId !== ownerId && !!me && mentionsMember(message.text, me)}
        onRedraw={message.kind === "ai" && hasAi(message.speaker) && !closed && state.status === "open" && !uploading && !submitting.current ? redraw : undefined} />)}
      {Object.entries(state.sending).map(([id, text]) => <article key={id} className="msc-teammates-message is-user is-sending" aria-busy="true">
        {text ? <MathText text={text} /> : <ImagePlus size={16} aria-hidden="true" />}</article>)}
      {state.notices.filter(item => item.reason === "owner_cap").map(item => <p key={item.key} className="msc-teammates-status" role="status">{notice(item)}
        <button type="button" className="msc-btn msc-btn-text" aria-label={copy.cancel} onClick={() => dismiss(item.key)}>×</button></p>)}
      {state.thinking && <p className="msc-teammates-preview msc-room-thinking" role="status"><BounceDots motion="chat" />{copy.aiThinking(nameOfAi(state.thinking.speaker))}</p>}
    </div>
    <JumpToLatestButton visible={!atBottom} onClick={jumpToLatest} />
    </div>
    <div className="msc-teammates-foot">
      {state.status === "connecting" && <p className="msc-teammates-status" role="status">{copy.connecting}</p>}
      {state.status === "reconnecting" && <p className="msc-teammates-status" role="status">{copy.reconnecting}</p>}
      {closed && <p className="msc-teammates-status" role="status">{copy.closedRoom}</p>}
      {state.notices.filter(item => item.reason !== "owner_cap").map(item => <p key={item.key} className="msc-teammates-status" role="status">{notice(item)}
        <button type="button" className="msc-btn msc-btn-text" aria-label={copy.cancel} onClick={() => dismiss(item.key)}>×</button></p>)}
      {error && <p role="alert">{error}</p>}
      {!closed && unread.length > 0 && <button type="button" className="msc-btn msc-btn-text msc-room-mentioned" aria-label={copy.mentionedYouJump} onClick={jumpToMention}>{copy.mentionedYou(unread.length)}</button>}
      {!closed && pics.images.length > 0 && <div className="msc-teammates-attachments msc-room-attachments">
        {pics.images.map((image, index) => <div className="msc-room-attachment" key={image.key} data-state={image.status}>
          <div className="msc-room-attachment-preview" aria-busy={image.status === "compressing" || image.status === "uploading"}>
            <ImageViewer src={image.dataUrl} alt={copy.attachedImage} label={copy.attachedImage} />
            {(image.status === "compressing" || image.status === "uploading") && <span className="msc-room-attachment-loader" aria-hidden="true"><Loader2 className="msc-spin" size={28} /></span>}
          </div>
          <span role="status">{image.status === "compressing" ? copy.imageCompressing : image.status === "uploading" ? copy.imageUploading : image.status === "ready" ? copy.imageReady : copy.imageFailed}</span>
          {image.status === "failed" && pics.allowed && <button type="button" className="msc-btn msc-btn-text" disabled={uploading} onClick={() => pics.retry(image)}>{copy.imageRetry}</button>}
          <button type="button" className="msc-btn msc-btn-ghost" aria-label={copy.imageRemove} disabled={uploading} onClick={() => pics.remove(index)}><X size={16} aria-hidden="true" /></button>
        </div>)}
      </div>}
      {!closed && <form className="msc-teammates-composer" onSubmit={send}>
        {mentionChoices.length > 0 && <ul className="msc-mention-picker" role="listbox" aria-label={copy.mentionList}>
          {mentionChoices.map((choice, index) => <li key={choice.id} role="option" aria-selected={index === Math.min(mentionAt, mentionChoices.length - 1)}>
            <button type="button" tabIndex={-1} disabled={uploading} onMouseDown={event => event.preventDefault()} onClick={() => pickMention(choice)}>
              {choice.kind !== "member" && <SpeakerBadge id={choice.id} name={choice.name} gender={choice.gender} />}{choice.name}
              {choice.kind === "teacher" && <small className="msc-mates-tag">{copy.teacherTag}</small>}
              {choice.kind === "teammate" && <small className="msc-mates-tag">{copy.aiOf(choice.owner || "")}</small>}</button></li>)}
        </ul>}
        {pics.allowed && <label className={`msc-btn msc-btn-ghost msc-teammates-image${uploading ? " is-disabled" : ""}`} role="button" tabIndex={uploading ? -1 : 0}
          aria-disabled={uploading || undefined} aria-label={copy.attachImage} title={copy.attachImage} onKeyDown={activateHiddenFileInput}>
          {pics.busy ? <Loader2 size={16} className="msc-spin" aria-hidden="true" /> : <ImagePlus size={16} aria-hidden="true" />}
          <input type="file" accept="image/*" multiple className="msc-visually-hidden" tabIndex={-1} disabled={uploading}
            onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ""; void pics.add(files); }} />
        </label>}
        <VoiceInputButton value={input} onChange={next => setInput(next.slice(0, MULTIPLAYER_TEXT_MAX))} label={copy.voice} disabled={uploading} />
        <label htmlFor="room-input" className="msc-visually-hidden">{copy.placeholder}</label>
        <textarea id="room-input" ref={inputRef} className={`msc-textarea${imeComposing ? ` ${IME_COMPOSING_CLASS}` : ""}`} value={input} disabled={uploading} rows={1} maxLength={MULTIPLAYER_TEXT_MAX} placeholder={copy.placeholder}
          aria-autocomplete="list" onChange={event => { setInput(event.target.value); trackCaret(event.target); }}
          onCompositionStart={() => setImeComposing(true)} onCompositionEnd={() => setImeComposing(false)}
          onSelect={event => trackCaret(event.currentTarget)} onBlur={() => setMentionClosed(mention?.start ?? -1)} onFocus={() => setMentionClosed(-1)}
          onKeyDown={event => {
            if (mentionChoices.length) {
              const at = Math.min(mentionAt, mentionChoices.length - 1);
              if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setMentionAt((at + (event.key === "ArrowDown" ? 1 : mentionChoices.length - 1)) % mentionChoices.length); return; }
              if (event.key === "Escape") { event.preventDefault(); setMentionClosed(mention!.start); return; }
              if (event.key === "Tab" || isSubmitEnter(event)) { event.preventDefault(); pickMention(mentionChoices[at]); return; }
            }
            if (isSubmitEnter(event)) { event.preventDefault(); void send(); }
          }}
          onPaste={event => { const files = pics.allowed && !uploading ? imageFilesFromClipboard(event.clipboardData) : []; if (files.length) { event.preventDefault(); void pics.add(files); } }} />
        <button type="submit" className="msc-btn msc-btn-primary" aria-label={copy.send} title={copy.send} disabled={uploading || !pics.ready || state.status !== "open" || !input.trim() && !pics.images.length}><Send size={18} aria-hidden="true" /></button>
      </form>}
    </div>
  </section>;
}

export const Message = memo(function Message({ roomId, cache, message, mine, hidden, mentioned, onRedraw }: { roomId: string; cache: RoomImageCache; message: RoomMessage; mine: boolean; hidden: boolean; mentioned: boolean; onRedraw?: (speaker: string) => void }) {
  const speaker = message.kind === "ai" ? message.speaker : "";
  const redraw = useCallback(() => onRedraw?.(speaker), [onRedraw, speaker]);
  if (message.kind === "ai") return <article className="msc-teammates-message msc-room-ai" data-speaker={message.speaker === "teacher" ? "teacher" : ""}>
    <strong><SpeakerBadge id={message.speaker} name={message.name} />{message.name}<small>{message.speaker === "teacher" ? copy.teacherTag : copy.aiOf(message.ownerNickname)}</small></strong>
    <div><DiagramText text={message.text} streaming={false} onRedraw={onRedraw ? redraw : undefined} renderText={text => <MathText text={text} />} /></div>
  </article>;
  if (hidden) return <p className="msc-meta msc-room-hidden">{copy.hidden}</p>;
  return <article className={`msc-teammates-message${mine ? " is-user" : " msc-room-human"}${mentioned ? " is-mentioned" : ""}`} data-seq={message.seq}>
    {!mine && <strong>{message.nickname}</strong>}
    {message.text && <MathText text={message.text} />}
    {message.images?.length ? <RoomMessageImages roomId={roomId} images={message.images} cache={cache} /> : null}
  </article>;
}, messageRowPropsEqual);

function ReportForm({ name, onSend, onCancel }: { name: string; onSend: (reason: MultiplayerReportReason, detail: string) => void; onCancel: () => void }) {
  const [reason, setReason] = useState<MultiplayerReportReason>("harassment"), [detail, setDetail] = useState("");
  return <form className="msc-mates-add-form msc-room-report" onSubmit={event => { event.preventDefault(); onSend(reason, detail.trim()); }}>
    <h3>{copy.reportTitle(name)}</h3>
    <fieldset><legend>{copy.reportReason}</legend>
      {MULTIPLAYER_REPORT_REASONS.map(value => <label key={value} className="msc-mates-check"><input type="radio" name="room-report-reason" checked={reason === value} onChange={() => setReason(value)} />{REASON_LABELS[value]}</label>)}
    </fieldset>
    <label className="msc-bot-profile-field" htmlFor="room-report-detail"><span>{copy.reportDetail}</span>
      <textarea id="room-report-detail" value={detail} maxLength={MULTIPLAYER_LIMITS.reportDetail} rows={3} onChange={event => setDetail(event.target.value)} /></label>
    <div className="msc-mates-editor-actions">
      <button type="submit" className="msc-btn msc-btn-primary">{copy.reportSend}</button>
      <button type="button" className="msc-btn msc-btn-text" onClick={onCancel}>{copy.cancel}</button>
    </div>
  </form>;
}
