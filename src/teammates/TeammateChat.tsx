import { messageRowPropsEqual } from "../ui/messageRowEquality.ts";
import { syncAnnotationLearning } from "../study/annotationLearningApi.ts";
import { appendQueuedDraft, draftIssue, restoreQueuedDraft, snapshotDraft, scheduleQueuedDraft, type TeammateDraft } from "./queuedDraft.ts";
import { hasUnreadyDraftImages } from "../images/studyImagePreupload.ts";
import { useImageDraftPreparation } from "../images/useImageDraftPreparation.ts";
import { studyImageUploadCopy } from "../copy/studyImageUpload.ts";
import { redactClassroomRecoveries } from "../ai/replyRecoveryStorage.ts";
import { useReplyQuote } from "../replyQuote/useReplyQuote.ts";
import { ReplyQuoteProvider, ReplyQuoteBody } from "../replyQuote/ReplyQuote.tsx";
import TeammateMemory from "./TeammateMemory.tsx";
import SpeakerBadge from "./SpeakerBadge.tsx";
import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { GraduationCap, ImagePlus, Loader2, LockKeyhole, MessagesSquare, MoreHorizontal, RotateCcw, Send, Square, Trash2 } from "lucide-react";
import VoiceInputButton from "../VoiceInputButton.tsx";
import { useEntitlement } from "../account/EntitlementProvider.tsx";
import { type CompressedStudyImage } from "../images/imageCompression.ts";
import { imageFilesFromClipboard } from "../images/pasteImages.ts";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import { useAutosizeTextarea } from "../ui/useAutosizeTextarea.ts";
import { useFollowLog } from "../ui/useFollowLog.ts";
import JumpToLatestButton from "../ui/JumpToLatestButton.tsx";
import { insertMention, mentionOptions, mentionQuery } from "./mentionQuery.ts";
import { useTeammateGroupsAllowed } from "./useTeammateGroupsAllowed.ts";
import { ImagePreviewStrip } from "../solve/conversationParts.tsx";
import { conversationCopy as cc } from "../copy/conversation.ts";
import { solveSessionCopy } from "../copy/solveSession.ts";
import { maxImagesPerTurnForPlan } from "../../shared/billing.ts";
import { deleteTeammateImages, readTeammateImages, saveTeammateImages, teammateImageBlocks } from "./teammateImages.ts";
import TeammateMessageImages from "./TeammateMessageImages.tsx";
import { privateAskExtra, speakerExtra } from "../../shared/teammateRequest.ts";
import { mentionedTeammates } from "../../shared/teammateMentions.ts";
import { afterReply, endTurn, learnerNamed as namedIn, mayGoOnline, followUpSpeakers, namedSpeakers, planSpeakers, privateAnswered, privateRecipient, recordPass, recordState, resumedAs, resumedTurn, withFollowUp,
  roundDone, searched, startRound, teacherJoinsUninvited, turnFlags, type RoundEvent, type RoundMode, type RoundState } from "../../shared/teammateRound.ts";
import { liveFromServerRound, liveStates, pauseWhileHidden, SERVER_ROUND_POLL_MS, serverRoundPollMs, type LiveEvent, type LiveRound } from "./liveRound.ts";
import BounceDots from "../ui/BounceDots.tsx";
import { useNavigate } from "react-router-dom";
import { pathForTab } from "../navigation.ts";
import { messageTime, startsExchange } from "./messageTime.ts";
import DiagramText from "../ui/DiagramText.tsx";
import FoldableMessage from "../ui/FoldableMessage.tsx";
import { MESSAGE_FOLD_HUGE } from "../../shared/messageFold.ts";
import SearchToggle from "../search/SearchToggle.tsx";
import { currentSearchChoice } from "../search/searchPreference.ts";
import { searchCopy } from "../copy/search.ts";
import { useTeacherProfile } from "./teacherProfile.ts";
import { useAuth } from "../auth/AuthContext.tsx";
import { memorySettingsFromMetadata } from "../../shared/memorySettings.ts";
import { useStudyData } from "../study/StudyDataProvider.tsx";
import { beginContribution, observeContribution, readClassroom, relayedFrom, stopContribution, classroomError } from "./classroomRuntime.ts";
import { TEAMMATES_ROOM_CHANGED, readHistorySessionRaw, updateTeammateClassroom } from "../localStudyStorage.ts";
import { roundStreams, runningTurn, streamServerTurn } from "./serverRoundStream.ts";
import { fetchServerRound, forgetServerRound, mergeServerRound, serverRoundFor, stopServerRound, submissionLocale, submitServerRound, ServerRoundUnavailable, type RoundSubmission } from "./serverRound.ts";
import { roundFits, roundLesson } from "../../shared/teammateRoundMerge.ts";
import type { TeammateRoundJob } from "../../shared/teammateRoundJob.ts";
import { TEAMMATE_IMAGES_MAX, TEAMMATE_LIMITS, type LessonMessage, type TeammateClassroom, type TeammateId, type TeammateMessage, type TeammateQuote, type TeammateRequestExtra, type TeammateDiscussionArchive, emptyClassroom } from "../../shared/teammates.ts";
import { applyRosterState, memberGender, pairTarget, type TeammateMember } from "../../shared/teammateRoster.ts";
import type { TeacherBotProfile } from "../../shared/botProfiles.ts";
import type { TeammateGender } from "../../shared/teammateIds.ts";
import type { MateStateUpdate } from "../../shared/mateState.ts";
import { readRoster, saveRoster, useRoster } from "./rosterStorage.ts";
import { teammatesCopy as copy } from "../copy/teammates.ts";
import { IME_COMPOSING_CLASS, isSubmitEnter } from "../ui/imeKeyboard.ts";
import { teammateName } from "./teammateName.ts";
import { ensureTeammateConversation, readTeammateConversation, resetTeammateConversation } from "./teammateConversation.ts";
import { latestLearnerMessage, peerRound } from "../../shared/peerRound.ts";
import { ensureDiscussionArchive } from "./discussionArchive.ts";
import "./teammates.css";

export type TeammateChatProps = {
  sessionId: string;
  /** The learner's teammates who can answer here: everyone in a group, one in a private chat. */
  members: readonly TeammateMember[];
  /** The teacher, when this chat includes it (a private chat with the teacher, or a group it was added to). */
  teacher?: TeacherBotProfile | null;
  /** The group this chat belongs to, so the teacher's notes on it are read and written back. */
  groupId?: string;
  /** Problem context on the solve page; empty on the teammates page. */
  problem: string; lesson: LessonMessage[]; subject: string; lessonBusy: boolean;
  renderText: (text: string) => ReactNode;
  lessonQuote?: TeammateQuote | null; onConsumeQuote?: () => void;
  /** "solve": discuss the current problem; "page": an open conversation on the teammates page. */
  context: "solve" | "page";
  placeholder: string;
  /** Shown instead of the composer when nobody can answer yet. */
  noMembers?: ReactNode;
  /** Called with every stored change, e.g. to update a conversation list. */
  onRoomChange?: (room: TeammateClassroom | null) => void;
  /** The page's own header row: the "more" button goes there, next to the page's settings, instead of a row of its own. */
  actionsHost?: HTMLElement | null;
  /** A private conversation between two participants: the learner reads it but does not write in it. */
  readOnly?: boolean;
  /** Opens a private conversation from a "Message to / from" line; without it the line goes to the teammates page. */
  onOpenPrivate?: (target: `dm:${string}`) => void;
};

/** The same completed body is used by group, teacher-only and read-only logs. */
export function TeammateMessageText({ message, groupId, memberCount, renderText }: {
  message: TeammateMessage;
  groupId?: string;
  memberCount: number;
  renderText: (text: string) => ReactNode;
}) {
  const who = message.from || (message.role !== "user" ? message.speaker : undefined);
  return <FoldableMessage text={message.text}
    limit={who === "teacher" && !groupId && memberCount === 0 ? MESSAGE_FOLD_HUGE : undefined}
    renderText={text => <DiagramText text={text} streaming={false} renderText={renderText} />} />;
}

/** Completed message rows only receive their own display values, never the changing log. */
export const TeammateMessageRow = memo(function TeammateMessageRow({ message, ownerId, sessionId, groupId, memberCount, renderText,
  readOnly, isNew, speakerName, speakerGender, speakerSlot }: {
  message: TeammateMessage; ownerId: string; sessionId: string; groupId?: string; memberCount: number;
  renderText: (text: string) => ReactNode; readOnly?: boolean; isNew: boolean;
  speakerName: string; speakerGender?: TeammateGender; speakerSlot?: number;
}) {
  const who = message.from || (message.role !== "user" ? message.speaker : undefined);
  const body = <>{message.quote && <blockquote className="msc-teammates-quote">{message.quote.text}</blockquote>}
    {message.role === "user" && message.images ? <TeammateMessageImages ownerId={ownerId} sessionId={sessionId} messageId={message.id} count={message.images} /> : null}
    <ReplyQuoteBody messageId={message.id} showMenu={!readOnly}>
      <TeammateMessageText message={message} groupId={groupId} memberCount={memberCount} renderText={renderText} />
    </ReplyQuoteBody></>;
  return <article className={`msc-teammates-message is-${message.from ? "assistant" : message.role}${isNew ? " is-new" : ""}${readOnly && who ? " is-bubble" : ""}`} data-teammate-message-id={message.id} data-speaker={message.role === "user" && !message.from ? "user" : who} data-speaker-slot={message.role === "user" && !message.from ? undefined : speakerSlot}>
    {readOnly && who
      ? <><span className="msc-teammates-face"><SpeakerBadge id={who} name={speakerName} gender={speakerGender} /></span>
        <div className="msc-teammates-bubble-col"><small>{speakerName}</small><div className="msc-teammates-bubble">{body}</div></div></>
      /* In a private conversation, the asking side's messages are theirs, not the learner's. */
      : <>{who && <strong><SpeakerBadge id={who} name={speakerName} gender={speakerGender} />{speakerName}</strong>}{body}</>}
  </article>;
}, messageRowPropsEqual);

export default function TeammateChat(props: TeammateChatProps) {
  const { accessToken, user, refreshSession } = useAuth();
  const { refreshLocalStudyData, isCurrentOwner } = useStudyData();
  const ownerId = user?.id || "";
  return ownerId && props.sessionId ? <Chat key={`${ownerId}:${props.sessionId}`} {...props} ownerId={ownerId}
    accessToken={accessToken} getSession={refreshSession} refresh={refreshLocalStudyData} isCurrentOwner={isCurrentOwner}
    remember={memorySettingsFromMetadata(user?.user_metadata).generate} /> : null;
}
type RuntimeProps = TeammateChatProps & { ownerId: string; accessToken: string; getSession: ReturnType<typeof useAuth>["refreshSession"];
  refresh: () => Promise<unknown>; isCurrentOwner: (owner: string) => boolean;
  /** 「从对话中记下新内容」开着：队友 state 块里的 remember 才写进名单。 */
  remember: boolean };
function Chat(props: RuntimeProps) {
  const { ownerId, sessionId, accessToken, getSession, refresh, renderText, members } = props;
  const [preview, setPreview] = useState("");
  /** Who the streamed preview of a round the server runs belongs to (a browser-run round's is its pending speaker). */
  const [previewSpeaker, setPreviewSpeaker] = useState<string | undefined>();
  const navigate = useNavigate();
  const [room, setRoom] = useState<TeammateClassroom | null>(null);
  // Names, faces and colours come from the whole roster: a teammate outside this chat can be asked privately and shows up
  // in "Message to / from" lines. Colours follow the roster order, as in the conversation list.
  const roster = useRoster(ownerId).members;
  const names = Object.fromEntries([...roster, ...members].map(member => [member.id, { name: member.name }]));
  const mentionNames = Object.fromEntries(members.map(member => [member.id, member.name]));
  const name = (id: string) => teammateName(id, names);
  const anyone = (id: unknown) => members.find(member => member.id === id) || roster.find(member => member.id === id);
  const genderOf = (id: string): TeammateGender | undefined => { const member = anyone(id); return member ? memberGender(member) : undefined; };
  const slot = (id: unknown) => { const index = roster.findIndex(member => member.id === id); return index >= 0 ? index : anyone(id) ? members.findIndex(member => member.id === id) : undefined; };
  const teacher = props.teacher || null;
  // The teacher is on call in every chat: a member where it was added, otherwise asked in with @teacher (D1).
  const onCall = useTeacherProfile(ownerId), teacherNow = teacher || onCall;
  names.teacher = { name: teacherNow.name };
  // Everyone who can answer here, in speaking order: the teammates, then the teacher.
  const mateIds = members.map(member => member.id);
  // Free accounts cannot talk in a group (two or more teammates); existing groups stay readable. The server checks too.
  const groupsAllowed = useTeammateGroupsAllowed();
  const groupLocked = !groupsAllowed && mateIds.length >= 2;
  const ids: Speaker[] = [...mateIds, ...(teacher ? ["teacher" as const] : [])];
  const group = ids.length > 1;
  // Who answers: everyone, unless the message @-names someone (the @ picker below); there is no separate target row.
  const target: Speaker | "all" = "all";
  const [more, setMore] = useState(false);
  const [shown, setShown] = useState(LOG_PAGE);
  // Live status of the round in progress and small events in the conversation (this visit only, never stored).
  const [round, setRound] = useState<LiveRound | null>(null), [events, setEvents] = useState<LiveEvent[]>([]);
  const addEvent = (event: Omit<LiveEvent, "key">) => setEvents(previous => [...previous, { ...event, key: `${event.kind}-${previous.length}` }]);
  // Messages that arrive while this chat is open slide in; the ones already there do not.
  const seen = useRef<Set<string> | null>(null);
  // Pictures for the next message, compressed like the ordinary chat; the plan sets whether and how many.
  const { entitlement, allFreeMode, canUploadImages } = useEntitlement();
  const maxImages = Math.min(TEAMMATE_IMAGES_MAX, allFreeMode ? maxImagesPerTurnForPlan("max")
    : entitlement ? entitlement.maxImagesPerTurn ?? maxImagesPerTurnForPlan(entitlement.effectivePlanKey || entitlement.planKey) : maxImagesPerTurnForPlan("free"));
  const [images, setImages] = useState<CompressedStudyImage[]>([]), [imageBusy, setImageBusy] = useState(false);
  const prepareImages = useImageDraftPreparation(ownerId, images, sessionId);
  const addImages = async (files: File[]) => {
    if (!files.length) return;
    const room = maxImages - images.length;
    if (room <= 0) { setError(solveSessionCopy.imageLimit(maxImages)); return; }
    setImageBusy(true); setError("");
    try {
      const read = await prepareImages(files, setImages, maxImages, current);
      if (!read.isCurrent()) return;
      if (read.dropped) setError(solveSessionCopy.imageLimitDropped(maxImages)); else if (read.errors.length) setError(read.errors[0]);
    } finally { if (current()) setImageBusy(false); }
  };
  const [input, setInput] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [imeComposing, setImeComposing] = useState(false);
  const inputRef = useAutosizeTextarea(input);
  // The next request can read this correction; an already running request cannot.
  const [queued, setQueued] = useState<TeammateDraft | null>(null), queuedRef = useRef<TeammateDraft | null>(null);
  const [queueStage, setQueueStage] = useState<"waiting" | "received" | "sending" | "delivered" | null>(null);
  const queueCut = useRef<{ id: string; result: Promise<TeammateRoundJob | null> } | null>(null);
  const scheduled = useRef<(() => void) | null>(null);
  const takeQueued = () => { const payload = queuedRef.current; queuedRef.current = null; setQueued(null); return payload; };
  const returnDraft = (payload: TeammateDraft) => {
    // A later draft may already have four pictures. Keep everything, and validate before the next send.
    setInput(previous => restoreQueuedDraft(payload, { text: previous, images: [] }).text);
    setImages(previous => restoreQueuedDraft(payload, { text: "", images: previous }).images);
    if (payload.quote && !quoteNow.current) setReturnedQuote(payload.quote);
  };
  const restoreQueued = () => {
    if (scheduled.current) { scheduled.current(); scheduled.current = null; }
    const payload = takeQueued(); if (payload) returnDraft(payload);
    setQueueStage(null);
  };
  const [caret, setCaret] = useState(0), [mentionClosed, setMentionClosed] = useState(-1), [mentionAt, setMentionAt] = useState(0);
  const stopping = useRef(false);
  // The log follows new messages and the streaming preview while the learner is at the bottom, so a discussion can be watched.
  const log = useRef<HTMLDivElement | null>(null);
  const mounted = useRef(true), busyRef = useRef(false), controller = useRef<AbortController | null>(null);
  const latest = useRef(props); latest.current = props;
  const identity = { ownerId, sessionId };
  const current = () => mounted.current && latest.current.ownerId === ownerId && latest.current.sessionId === sessionId && latest.current.isCurrentOwner(ownerId);
  const sync = async (next: TeammateClassroom | null) => { if (!current()) return; setRoom(next); latest.current.onRoomChange?.(next); await refresh(); if (next && !next.pending) void syncAnnotationLearning(ownerId, sessionId, props.subject, next.messages, current).catch(() => {}); };
  useEffect(() => {
    mounted.current = true;
    void readClassroom(identity).then(next => {
      if (!current()) return;
      setRoom(next);
      // A round handed to the server earlier (the learner left, or reloaded) is followed again; its results are merged.
      const handed = serverRoundFor(ownerId, sessionId);
      if (handed) void runRef.current(false, false, undefined, false, undefined, handed.roundId);
      else if (next?.pending) setError(copy.pending);
    }).catch(() => { if (current()) setError(copy.changed); });
    return () => { mounted.current = false; controller.current?.abort(); if (scheduled.current) scheduled.current(); scheduled.current = null; };
  }, [ownerId, sessionId]);
  // Messages merged from another device (teammates cloud sync) appear here when this chat is idle.
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.ownerId !== ownerId || detail?.sessionId !== sessionId || busyRef.current) return;
      void readClassroom(identity).then(next => { if (current() && !busyRef.current) { setRoom(next); latest.current.onRoomChange?.(next); } }).catch(() => {});
    };
    window.addEventListener(TEAMMATES_ROOM_CHANGED, onChange);
    return () => window.removeEventListener(TEAMMATES_ROOM_CHANGED, onChange);
  }, [ownerId, sessionId]);
    // A removed teammate cannot stay selected.
  const { atBottom, jumpToLatest, setFollowing, onScroll: followLog } = useFollowLog(log, [room?.messages.length, preview, more, busy, round?.active, round?.previewing]);
  const localReply = useReplyQuote({ ownerId, sessionId, messages: room?.messages.map(m => ({ ...m, displayText: m.text })) || [], busy });
  const [returnedQuote, setReturnedQuote] = useState<TeammateQuote | null>(null);
  const selectedQuote = props.lessonQuote || localReply.quote || returnedQuote;
  const quote = selectedQuote ? { messageId: selectedQuote.messageId, text: selectedQuote.text } : null;
  const quoteNow = useRef(quote); quoteNow.current = quote;
  const consumeQuote = () => { props.onConsumeQuote?.(); localReply.didSend(); setReturnedQuote(null); };
  const detachDraft = (payload: TeammateDraft, originalText: string) => {
    setInput(previous => previous === originalText ? "" : previous);
    setImages(previous => previous.filter(image => !payload.images.includes(image)));
    if (payload.quote && quoteNow.current?.messageId === payload.quote.messageId && quoteNow.current.text === payload.quote.text) consumeQuote();
  };
  // A message that @-names nobody goes first to whoever the learner's previous message @-named (they may stay silent).
  const followUpFor = (text: string, before: readonly TeammateMessage[] | undefined): Speaker[] => {
    if (namedSpeakers(text, ids, mentionNames, teacherNow.name).length || mentionedTeammates(text, mentionNames).all) return [];
    const previous = [...before || []].reverse().find(message => message.role === "user" && !message.from);
    return followUpSpeakers(previous?.text, ids, mentionNames, teacherNow.name);
  };
  const planWith = (text: string, followUp: readonly Speaker[]) => withFollowUp(planSpeakers(text, target, ids, mentionNames, teacherNow.name), followUp);
  const plan = (text: string) => planWith(text, followUpFor(text, room?.messages));
  // What the speaker gets besides the discussion: its persona and the state it keeps (from the latest stored roster).
  const requestExtra = (speaker: Speaker, messages: readonly TeammateMessage[], askedBy?: string): TeammateRequestExtra =>
    speakerExtra({ roster: readRoster(ownerId), ids, groupsAllowed, teacher: latest.current.teacher || onCall, groupId: latest.current.groupId, name }, speaker, messages, askedBy);
  // The reply's hidden state block updates the speaker's level and memories (and the teacher's notes on this group).
  const writeState = (speaker: string, update: MateStateUpdate | null) => {
    if (!update || !current()) return;
    try { saveRoster(ownerId, applyRosterState(readRoster(ownerId), speaker, update, latest.current.groupId, { remember: props.remember })); } catch { /* state is best-effort */ }
  };
  // The learner asked for this person by name (or for the teacher), so going to ask them is not the speaker's own idea.
  const learnerNamed = (text: string, id: string) => namedIn(text, id as Speaker, name);

  // Asking privately: the question goes into the two participants' own conversation (the learner can read it), the one
  // asked answers there, and the answer comes back. Two calls; the conversation keeps every exchange between the pair.
  const askPrivately = async (from: Speaker, to: Speaker, text: string, signal: AbortSignal): Promise<string | null> => {
    const { sessionId: pairId, room: opened } = await ensureTeammateConversation(ownerId, pairTarget(from, to), `${name(from)} ↔ ${name(to)}`);
    if (!current()) return null;
    const pair = { ownerId, sessionId: pairId };
    // Only this run asks in a pair, so a reply still pending there is left from an ask that was cut off (a reload, a closed
    // page, a failure): it is discarded first, or the pair could never be asked again (its view is read-only).
    const pairRoom = opened.pending ? await stopContribution(pair, opened, accessToken, getSession, () => true) : opened;
    const extra = privateAskExtra(readRoster(ownerId), latest.current.teacher || onCall, from, to, name);
    // The problem being discussed goes along, so the one asked knows what the question is about (solve page).
    let room = await beginContribution(pair, pairRoom, to, text, latest.current.problem, [], undefined, undefined, false, extra, { from });
    try {
      room = await observeContribution({ ...pair, room, accessToken, getSession, signal, isCurrent: current, subject: props.subject,
        onState: (speaker, update) => { if (update && current()) try { saveRoster(ownerId, applyRosterState(readRoster(ownerId), speaker, update, undefined, { remember: props.remember })); } catch { /* best-effort */ } } });
    } catch (cause) {
      // Stopped, left or failed: the pair's pending reply is cancelled and cleared even after this chat has gone away.
      const asked = room;
      void readClassroom(pair).then(latestPair => latestPair?.pending ? stopContribution(pair, latestPair, accessToken, getSession, () => true) : asked)
        .catch(() => undefined);
      throw cause;
    }
    const answer = room.messages.at(-1);
    return answer?.role === "assistant" && answer.speaker === to ? answer.text : null;
  };
  const roundAuth = (signal?: AbortSignal) => ({ accessToken, getSession, signal });
  const requestQueueCut = (roundId: string, signal?: AbortSignal) => {
    if (queueCut.current?.id === roundId) return queueCut.current.result;
    const result = stopServerRound(roundId, roundAuth(signal), true).then(job => {
      if (current() && queuedRef.current) setQueueStage("received");
      return job;
    });
    queueCut.current = { id: roundId, result };
    // enqueue requests the cut immediately; follow observes and handles any failure.
    void result.catch(() => {});
    return result;
  };
  /** Hands the round to the server with everything it needs; null when the browser should run it itself. */
  const handToServer = async (state: RoundState, room: TeammateClassroom, question: string, userMessageId: string, quote: TeammateQuote | undefined,
    archive: TeammateDiscussionArchive | undefined, signal: AbortSignal): Promise<string | null> => {
    const session = await readHistorySessionRaw(ownerId, sessionId);
    const roster = readRoster(ownerId), teacher = latest.current.teacher || onCall;
    const blocks = await teammateImageBlocks(await readTeammateImages(ownerId, sessionId, userMessageId));
    // In a private chat its one speaker may go and ask someone privately: the server needs those conversations as they are.
    const pairs: Record<string, TeammateClassroom> = {};
    if (!group) for (const other of ["teacher", ...roster.members.map(member => member.id)].filter(id => id !== ids[0])) {
      const pair = await readTeammateConversation(ownerId, pairTarget(ids[0], other));
      if (pair && !pair.pending) pairs[pairTarget(ids[0], other)] = pair;
    }
    const submission: RoundSubmission = { sessionId, subject: props.subject, locale: submissionLocale(), userMessageId, question,
      problem: String(session?.problem || latest.current.problem), lesson: roundLesson(Array.isArray(session?.messages) ? session!.messages as LessonMessage[] : latest.current.lesson),
      ...(quote ? { quote } : {}), ...(blocks.length ? { images: blocks.length } : {}), ...(archive ? { archive } : {}),
      room, roster, teacher, ...(latest.current.groupId ? { groupId: latest.current.groupId } : {}), groupsAllowed,
      names: { ...Object.fromEntries([...roster.members, ...members].map(member => [member.id, member.name])), teacher: teacherNow.name },
      ...(Object.keys(pairs).length ? { pairs } : {}), round: state };
    if (!roundFits(submission)) return null;
    try { return await submitServerRound(ownerId, submission, blocks, roundAuth(signal)); }
    catch (cause) { if (cause instanceof ServerRoundUnavailable) return null; throw cause; }
  };
  /** Follows a round the server runs: merges what is new, shows who is speaking, and ends with the round. A message
   * typed meanwhile cuts in once the speaker of the moment is done: the rest of the round is skipped. */
  const follow = async (roundId: string, signal: AbortSignal) => {
    let shown = 0, revision = -1, mergedAt: string | undefined, changedAt = Date.now(), mergedTime = 0;
    const merge = async (job: TeammateRoundJob) => {
      const merged = await mergeServerRound(ownerId, job, roundAuth(signal), { remember: props.remember });
      if (merged && merged.revision !== revision) { revision = merged.revision; await sync(merged); }
      for (const event of job.events.slice(shown)) addEvent({ kind: event.kind, after: event.after, who: event.who });
      shown = job.events.length;
    };
    // The speaking turn's reply, streamed while it is written (only when the server streams; default off).
    let live: { jobId: string; abort: AbortController; shown: boolean } | undefined;
    const endLive = () => {
      if (!live) return;
      live.abort.abort(); live = undefined;
      setPreview(""); setPreviewSpeaker(undefined);
    };
    const watchLive = (job: TeammateRoundJob) => {
      const turn = roundStreams(roundId) ? runningTurn(job) : null;
      if (turn?.jobId === live?.jobId) return;
      endLive();
      if (!turn) return;
      const abort = new AbortController(), mine = { jobId: turn.jobId, abort, shown: false };
      signal.addEventListener("abort", () => abort.abort(), { once: true });
      live = mine;
      void streamServerTurn(turn.jobId, roundAuth(abort.signal), text => {
        if (abort.signal.aborted || !current()) return;
        if (text) mine.shown = true; setPreviewSpeaker(turn.speaker); setPreview(text);
        if (text) setRound(previous => previous && !previous.previewing ? { ...previous, previewing: true } : previous);
      }).catch(() => {});
    };
    try { for (;;) {
      signal.throwIfAborted();
      if (!current()) return;
      if (queuedRef.current || queueCut.current?.id === roundId) await requestQueueCut(roundId, signal);
      const job = await fetchServerRound(roundId, roundAuth(signal));
      // Gone: finished and already merged elsewhere (the teammates page merges open rounds too); show what was merged.
      if (!job) { forgetServerRound(ownerId, roundId); await sync(await readClassroom(identity)); return; }
      // Another merge of the same round may be writing at the same moment (the teammates page merges open rounds too):
      // this one tries again on the next read; merging is by message id, so nothing is added twice.
      // An unchanged round is merged again only at the old pace (a merge that found the conversation busy catches up):
      // the faster reads cost one request each and nothing more.
      const version = `${job.updatedAt}|${job.status}|${job.turns.length}|${job.privateAsks.length}|${job.events.length}`;
      if (version !== mergedAt || Date.now() - mergedTime >= SERVER_ROUND_POLL_MS) {
        try { await merge(job); } catch (cause) { if (signal.aborted) throw cause; await pauseWhileHidden(SERVER_ROUND_POLL_MS, signal); continue; }
        if (version !== mergedAt) changedAt = Date.now();
        mergedAt = version; mergedTime = Date.now();
      }
      if (job.status !== "running") {
        if (job.status === "failed") throw Object.assign(new Error(""), { reason: job.error });
        return;
      }
      watchLive(job);
      setRound({ ...liveFromServerRound(job), previewing: Boolean(live?.shown) });
      // The server stops between tasks, preserving the active reply even when it chains steps.
      // A request sent during this GET is handled immediately by enqueue and confirmed on the next read.
      if (queuedRef.current) await requestQueueCut(roundId, signal);
      await pauseWhileHidden(serverRoundPollMs(Date.now() - changedAt), signal);
    } } finally { endLive(); }
  };
  // peers: the teammates discuss among themselves for one round, continuing from the learner's latest message.
  // watching: a round already handed to the server (found on opening the chat), followed until it ends.
  const run = async (resume = false, retryFailed = false, suggestedQuestion?: string, peers = false, queuedSend?: TeammateDraft, watching?: string) => {
    // A queued message was taken off the queue to be sent: if it does not get delivered, it goes back into the box.
    let returned = false, detached: TeammateDraft | undefined = queuedSend;
    const giveBack = () => { if (!returned && detached && current()) { returned = true; returnDraft(detached); } };
    if (busyRef.current || props.lessonBusy || !accessToken || !current()) { giveBack(); return; }
    // Pictures go with a typed message only (not with a suggested starter, a peer round or a resume).
    const originalText = input;
    const payload = queuedSend || snapshotDraft({ text: suggestedQuestion ?? input,
      images: !resume && !peers && suggestedQuestion === undefined ? images : [], quote });
    const sending = payload.images, turnQuote = payload.quote;
    const issue = !resume && !peers && !watching ? draftIssue(payload, maxImages) : null;
    if (issue) { setError(issue === "unready" ? studyImageUploadCopy.wait : issue === "images" ? solveSessionCopy.imageLimit(maxImages) : copy.tooLong); giveBack(); return; }
    let question = peers ? "" : payload.text.trim() || (sending.length ? copy.imageOnly : "");
    if (!resume && !peers && !watching && !question) return;
    busyRef.current = true; setBusy(true); setError(""); setPreview(""); setFollowing(true);
    if (queuedSend) setQueueStage("sending");
    else if (!queuedRef.current) setQueueStage(null);
    if (!resume && !peers && !watching && !queuedSend && suggestedQuestion === undefined) {
      detached = payload; detachDraft(payload, originalText);
    }
    const abort = new AbortController(); controller.current = abort;
    let failed = false, delivered = false;
    try {
      let next = await readClassroom(identity);
      abort.signal.throwIfAborted();
      if (!current()) return;
      if (watching) { delivered = true; await follow(watching, abort.signal); return; }
      const learner = peers ? latestLearnerMessage(next?.messages || []) : undefined;
      if (peers && !learner) throw new Error(copy.changed);
      if (learner) question = learner.text;
      const mode: RoundMode = resume ? "resume" : peers ? "peers" : "message";
      // Who speaks, how the round grows and when it ends: shared/teammateRound.ts (the server will run the same steps).
      // Going online is decided once per round (each request also enforces its own limits on the server).
      const followUp = mode === "message" && !suggestedQuestion ? followUpFor(question, next?.messages) : [];
      let state = startRound({ mode, ids, selected: resume ? [] : peers ? peerRound(mateIds, next!.messages) : planWith(question, followUp),
        named: mode === "message" ? namedSpeakers(question, ids, mentionNames, teacherNow.name) : [], followUp, online: currentSearchChoice() });
      let lastUpdate: MateStateUpdate | null = null;
      const onState = (speaker: string, update: MateStateUpdate | null) => {
        writeState(speaker, update); lastUpdate = update; state = recordState(state, speaker as Speaker, update);
      };
      if (!resume && !state.selected.length) return;
      const lastId = () => next?.messages.at(-1)?.id || "";
      const showEvents = (events: readonly RoundEvent[]) => { for (const event of events) addEvent({ kind: event.kind, after: lastId(), who: event.who }); };
      if (peers) addEvent({ kind: "peerStart", after: lastId() });
      setRound({ order: resume && next?.pending ? [next.pending.speaker] : [...state.selected], active: 0, previewing: false, pictures: (learner ? learner.images || 0 : sending.length) > 0 });
      let userMessageId: string | undefined = learner?.id;
      const pictures = learner ? learner.images || 0 : sending.length;
      // A new message's pictures are stored under its id first, so every speaker (and a reload) can send them.
      const newMessageId = sending.length ? `msg-${crypto.randomUUID()}` : undefined;
      if (newMessageId) await saveTeammateImages(ownerId, sessionId, newMessageId, sending.map(image => ({ blob: image.blob, mediaType: image.mediaType })));
      if (!resume && next?.pending) { await sync(next); setError(copy.pending); return; }
      // A long discussion goes as "archived summary + recent messages", the same for every speaker this round (task C).
      const archive = resume ? undefined : await ensureDiscussionArchive({ ownerId, sessionId, messages: next?.messages || [], nameOf: name,
        auth: { accessToken, getSession, signal: abort.signal } });
      abort.signal.throwIfAborted();
      if (!current()) return;
      // The server runs the round (B4), so it finishes after the learner leaves; the browser runs it itself only when
      // the server cannot take it (an older deployment, unavailable, or a round that does not fit).
      if (!resume && !retryFailed) {
        if (mode === "message") {
          // The learner's message is stored first (as the first turn would store it); a fallback answers that same message.
          const id = newMessageId || `msg-${crypto.randomUUID()}`, text = question.trim(), at = new Date().toISOString();
          next = await updateTeammateClassroom(ownerId, sessionId, next, currentRoom => {
            const room = currentRoom || emptyClassroom();
            if (room.pending) throw new Error(copy.pending);
            return { ...room, revision: room.revision + 1, messages: [...room.messages, { id, role: "user", text, at, ...(turnQuote ? { quote: turnQuote } : {}), ...(sending.length ? { images: sending.length } : {}) }] };
          });
          userMessageId = id; delivered = true;
          if (queuedSend) setQueueStage("delivered");
          await sync(next);
        }
        const handed = await handToServer(state, next!, question, userMessageId!, mode === "message" ? turnQuote || undefined : undefined, archive, abort.signal);
        if (handed) { delivered = true; await follow(handed, abort.signal); return; }
      }
      // A round the browser runs: reloading resumes only the admitted contribution.
      // A resumed reply is turn 0; when it goes to ask someone privately, the relay back runs as a normal next turn
      // (audit E3), so the round grows past 1 only through that ask.
      while (!roundDone(state)) {
        if (queuedRef.current) break;
        const index = state.index;
        setPreview("");
        abort.signal.throwIfAborted();
        if (!current()) return;
        if (!resumedTurn(state)) setRound(previous => previous && { ...previous, order: [...state.selected], active: index, previewing: false, recalling: false, asking: undefined });

        if (!resumedTurn(state)) {
          const speaker = state.selected[index], { askedBy, ...flags } = turnFlags(state);
          next = await beginContribution(identity, next, speaker, question, latest.current.problem, latest.current.lesson,
            peers ? undefined : turnQuote || undefined, userMessageId, true, { ...requestExtra(speaker, next?.messages || [], askedBy), ...(archive ? { archive } : {}), ...flags, ...(pictures ? { images: pictures } : {}) },
            { messageId: newMessageId, images: sending.length || undefined });
          userMessageId = next.pending!.userMessageId;
          delivered = true;
          if (queuedSend) setQueueStage("delivered");
          if (teacherJoinsUninvited(state)) addEvent({ kind: "teacherJoined", after: next.messages.at(-1)?.id || "" });
          await sync(next);
        }
        if (!next?.pending) throw new Error(copy.changed);
        abort.signal.throwIfAborted();
        if (!current()) return;
        if (queuedRef.current) {
          // A correction arrived while the pending request was being prepared, before model submission.
          await sync(await stopContribution(identity, next, accessToken, getSession, current));
          break;
        }
        lastUpdate = null;
        const speakerNow = next.pending.speaker, before = next.messages;
        if (resumedTurn(state)) {
          state = resumedAs(state, speakerNow);
          // The relay after a resumed reply answers the same learner message as the reply itself.
          question ||= latestLearnerMessage(before)?.text || "";
          userMessageId ||= next.pending.userMessageId;
        }
        // A resumed reply that itself relays an answer must not start another ask.
        const resumedRelay = resumedTurn(state) && Boolean(relayedFrom(next.pending.input).replyFrom);
        const requested = (to: Speaker) => learnerNamed(question, to);
        // In a private chat, going to ask someone is decided before the reply is stored, so the reply carries it (sentTo)
        // and the chat shows "Message to …" after it from then on, reloads included.
        const sendsTo = (update: MateStateUpdate | null) => privateRecipient(state, { speaker: speakerNow, update, before, resumedRelay, requested,
          known: to => readRoster(ownerId).members.some(member => member.id === to) });
        const answer = state.answers[index];
        next = await observeContribution({ ...identity, room: next, accessToken, getSession, signal: abort.signal, isCurrent: current, subject: props.subject, retryFailed, onState,
          // A relay resumed after a reload still says whose answer it passes on (the frozen request names it).
          sendsTo, ...(answer ? { replyFrom: answer.id } : resumedTurn(state) ? relayedFrom(next.pending.input) : {}),
          webSearch: mayGoOnline(state), onSearch: status => { if (status === "searching") state = searched(state); },
          onPass: speaker => { state = recordPass(state, speaker as Speaker); const passed = [...state.passed]; setRound(previous => previous && { ...previous, passed }); }, onPreview: text => { if (current() && !abort.signal.aborted) { setPreview(text); if (text) setRound(previous => previous && !previous.previewing ? { ...previous, previewing: true } : previous); } },
          onRecall: recalling => { if (current() && !abort.signal.aborted) setRound(previous => previous && Boolean(previous.recalling) !== recalling ? { ...previous, recalling } : previous); } });
        await sync(next);
        const replied = afterReply(state, { speaker: speakerNow, update: lastUpdate, messages: next.messages, resumedRelay, requested });
        state = replied.state; showEvents(replied.events);
        if (queuedRef.current) break;
        if (replied.privateAsk) {
          const { from, to, text } = replied.privateAsk;
          setRound(previous => previous && { ...previous, asking: { from, to } });
          state = privateAnswered(state, from, to, await askPrivately(from, to, text, abort.signal));
        }
        const ended = endTurn(state, next.messages);
        state = ended.state; showEvents(ended.events);
        if (queuedRef.current) break;
      }
    } catch (cause) {
      failed = true;
      if (current() && !abort.signal.aborted) setError(classroomError(cause));
    } finally {
      if (controller.current === abort) { controller.current = null; busyRef.current = false; if (current()) { setBusy(false); setRound(null); } }
      if (failed && queueCut.current) queueCut.current = null;
      if (!delivered) giveBack();
      if (queuedSend && !queuedRef.current && current()) setQueueStage(null);
      // The queued message goes out now; after a failure or a stop it goes back into the box instead.
      if (queuedRef.current && current()) {
        if (failed || abort.signal.aborted) restoreQueued();
        else {
          scheduled.current = scheduleQueuedDraft(() => current() ? takeQueued() : null, payload => {
            scheduled.current = null;
            void runRef.current(false, false, undefined, false, payload);
          });
        }
      }
    }
  };
  const runRef = useRef(run); runRef.current = run;
  const stop = async () => {
    if (stopping.current || !current()) return;
    stopping.current = true;
    controller.current?.abort(); controller.current = null; setPreview(""); busyRef.current = true; setBusy(true); setError(""); restoreQueued();
    let cancellationPending = false;
    try {
      const handed = serverRoundFor(ownerId, sessionId);
      if (handed) {
        const stopped = await stopServerRound(handed.roundId, roundAuth()).catch(() => null);
        if (stopped) { const merged = await mergeServerRound(ownerId, stopped, roundAuth(), { remember: props.remember }); if (merged && current()) await sync(merged); }
        else forgetServerRound(ownerId, handed.roundId);
      }
      const next = await readClassroom(identity); if (next && current()) await sync(await stopContribution(identity, next, accessToken, getSession, current, () => { cancellationPending = true; }));
      if (cancellationPending && current()) setError(copy.cancelPending);
      return cancellationPending;
    }
    catch (cause) { if (current()) setError(classroomError(cause)); }
    finally { stopping.current = false; busyRef.current = false; if (current()) setBusy(false); }
  };
  // Solve page: delete this problem's discussion. Teammates page: start over in the same conversation.
  const clear = async () => {
    if (!window.confirm(props.context === "solve" ? copy.confirmClear : copy.confirmReset)) return;
    const cancellationPending = await stop();
    if (!current()) return;
    try { const next = await readClassroom(identity); if (next?.pending) return;
      if (props.context === "page" && next) await sync(await resetTeammateConversation(ownerId, sessionId, next));
      else {
        await updateTeammateClassroom(ownerId, sessionId, next, () => null);
        if (next) await redactClassroomRecoveries(ownerId, sessionId, next.epoch);
        await deleteTeammateImages(ownerId, sessionId);
        await sync(null);
      }
      setMore(false); setError(cancellationPending ? copy.cancelPending : ""); }
    catch { if (current()) setError(copy.changed); }
  };
  // While my own round runs, the box stays open: what is sent then waits for the current speaker (see queuedRef).
  const ownRound = busy && (!room?.pending || room.pending.actorId === ownerId);
  const enqueue = () => {
    const draft = snapshotDraft({ text: input, images, quote });
    if ((!draft.text && !draft.images.length) || !plan(draft.text || copy.imageOnly).length) return;
    const result = appendQueuedDraft(queuedRef.current, draft, maxImages);
    if (imageBusy || result.issue) {
      setError(imageBusy || result.issue === "unready" ? studyImageUploadCopy.wait : result.issue === "images" ? solveSessionCopy.imageLimit(maxImages) : result.issue === "quote" ? copy.queuedQuoteConflict : copy.tooLong);
      return;
    }
    queuedRef.current = result.payload; setQueued(result.payload); setQueueStage("waiting"); setInput(""); setImages([]); consumeQuote(); setError("");
    const handed = serverRoundFor(ownerId, sessionId);
    if (handed) void requestQueueCut(handed.roundId);
  };
  const submit = () => { if (busy || queuedRef.current) enqueue(); else void run(); };
  // "@": who can be named here (the teacher can be @'d in any chat), filtered by what follows the "@".
  const mention = mentionQuery(input, caret);
  const mentionChoices = mention && mention.start !== mentionClosed
    ? mentionOptions([...ids, ...(ids.includes("teacher") ? [] : ["teacher" as const])].map(id => ({ id, name: id === "teacher" ? teacherNow.name : name(id) })), mention.query)
    : [];
  const pickMention = (choice: { name: string }) => {
    if (!mention) return;
    const next = insertMention(input, mention.start, caret, choice.name);
    setInput(next.text); setCaret(next.caret); setMentionAt(0);
    requestAnimationFrame(() => { const el = inputRef.current; if (el) { el.focus(); el.setSelectionRange(next.caret, next.caret); } });
  };
  const trackCaret = (el: HTMLTextAreaElement) => setCaret(el.selectionStart ?? el.value.length);
  const planned = plan(input);
  const canSend = !busy && !imageBusy && !props.lessonBusy && plan(input.trim() || (images.length ? copy.imageOnly : "")).length > 0;
  // Two or more teammates can keep discussing among themselves once the learner has said something.
  const peerOffered = mateIds.length >= 2 && Boolean(room && latestLearnerMessage(room.messages));
  const canPeer = peerOffered && !busy && !props.lessonBusy;
  const starter = plan(copy.start);
  const canStart = !busy && !props.lessonBusy && starter.length > 0;
  if (room && !seen.current) seen.current = new Set(room.messages.map(message => message.id));
  // Conversations keep every message; the log renders the newest page and reveals older ones on request.
  const total = room?.messages.length || 0, hiddenCount = Math.max(0, total - shown);
  const visible = room?.messages.slice(hiddenCount) || [];
  // "Message to X" after a reply whose speaker went to ask X privately, "Message from X" before the reply passing on the
  // answer; both open the two participants' own conversation (on the teammates page, or from the solve page via the URL).
  const relay = (kind: "to" | "from", speaker: string, other: string) => {
    const label = kind === "to" ? copy.relayTo(name(other)) : copy.relayFrom(name(other)), cut = label.lastIndexOf(name(other));
    const target = pairTarget(speaker, other);
    const open = () => props.onOpenPrivate ? props.onOpenPrivate(target) : navigate(`${pathForTab("teammates")}?with=${encodeURIComponent(target)}`);
    return <button type="button" className="msc-teammates-relay" data-relay={kind} data-speaker={other} data-speaker-slot={slot(other)} title={copy.relayOpen} onClick={open}>
      {cut < 0 ? label : <>{label.slice(0, cut)}<SpeakerBadge id={other} name={name(other)} gender={genderOf(other)} />{label.slice(cut)}</>}</button>;
  };
  const moreButton = <button type="button" className={`msc-btn msc-btn-ghost msc-teammates-more${more ? " is-active" : ""}`} aria-expanded={more} aria-label={copy.more} onClick={() => setMore(value => !value)}><MoreHorizontal size={18} /></button>;
  const previewWho = room?.pending?.speaker ?? previewSpeaker;
  return <ReplyQuoteProvider value={localReply.context}><section id="teammate-discussion" className={`msc-teammates msc-teammates-sheet is-${props.context}`} aria-label={copy.title}>
    {props.actionsHost && !props.readOnly && createPortal(moreButton, props.actionsHost)}
    {!props.readOnly && !props.actionsHost && <header className="msc-teammates-head">
      <h2>{copy.title}</h2>
      {!props.actionsHost && moreButton}
    </header>}
    {more ? <div className="msc-teammates-more-panel">
      {props.context === "solve" && <p className="msc-meta">{copy.noImage}</p>}
      {room && room.messages.length > 0 && <button type="button" className="msc-btn msc-btn-text" disabled={busy} onClick={() => void clear()}>
        {props.context === "solve" ? <><Trash2 size={14} />{copy.clear}</> : <><RotateCcw size={14} />{copy.newConversation}</>}</button>}
      <TeammateMemory ownerId={ownerId} sessionId={sessionId} room={room} />
    </div> : <>
    <div className="msc-teammates-log-wrap">
    <div className="msc-teammates-log" aria-busy={busy} ref={log} onScroll={followLog}>
      {/* A private chat starts with the teammate asking what to learn together (local text: no model call, not stored). */}
      {props.context === "page" && !room?.messages.length && members.length === 1 && !teacher && <article className="msc-teammates-message is-assistant is-opener" data-speaker={members[0].id} data-speaker-slot={0}>
        <strong><SpeakerBadge id={members[0].id} name={members[0].name} gender={memberGender(members[0])} />{members[0].name}</strong>
        <div>{members[0].state?.focus ? copy.continueFocus(members[0].state.focus) : copy.askFocus}</div>
      </article>}
      {props.context === "solve" && !room?.messages.length && members.length > 0 && <button type="button" className="msc-teammates-starter" disabled={!canStart} onClick={() => void run(false, false, copy.start)}>{copy.start}</button>}
      {hiddenCount > 0 && <button type="button" className="msc-btn msc-btn-text msc-teammates-earlier" onClick={() => { setFollowing(false); setShown(count => count + LOG_PAGE); }}>
        {copy.showEarlier(Math.min(LOG_PAGE, hiddenCount))}</button>}
      {visible.map((message, at) => {
        const who = message.from || (message.role !== "user" ? message.speaker : undefined);
        const previous = at > 0 ? visible[at - 1] : room?.messages[hiddenCount - 1];
        return <Fragment key={message.id}>
          {/* A private conversation reads like a chat log: the time where an exchange starts, each side with its face. */}
          {props.readOnly && startsExchange(message.at, previous?.at) && <p className="msc-teammates-time">{messageTime(message.at)}</p>}
          {message.replyFrom && who && relay("from", who, message.replyFrom)}
          <TeammateMessageRow message={message} ownerId={ownerId} sessionId={sessionId} groupId={props.groupId}
            memberCount={members.length} renderText={renderText} readOnly={props.readOnly}
            isNew={!!seen.current && !seen.current.has(message.id)} speakerName={who ? name(who) : ""}
            speakerGender={who ? genderOf(who) : undefined} speakerSlot={slot(who)} />
          {message.sentTo && who && relay("to", who, message.sentTo)}
          {events.filter(event => event.after === message.id).map(event => <p key={event.key} className="msc-teammates-event" data-event={event.kind}>
            {event.kind === "askedTeacher" ? copy.eventAskedTeacher(name(event.who || "")) : event.kind === "teacherJoined" ? copy.eventTeacherJoined(name("teacher")) : copy.eventPeerStart}</p>)}
        </Fragment>;
      })}
      {previewWho && preview && <article className="msc-teammates-preview" data-speaker={previewWho} data-speaker-slot={slot(previewWho)}>{<strong><SpeakerBadge id={previewWho} name={name(previewWho)} gender={genderOf(previewWho)} state="speaking" />{copy.previewLabel(name(previewWho))}</strong>}<div><DiagramText text={preview} renderText={renderText} /></div></article>}
      {round && busy && <LiveStrip round={round} name={name} slot={slot} gender={genderOf} />}
      {/* While a teammate is away asking someone privately, nothing is pending here, so Stop lives next to the strip. */}
      {round && busy && !props.readOnly && !room?.pending && <button type="button" className="msc-btn msc-btn-ghost msc-teammates-stop-ask" onClick={() => void stop()}><Square size={14} />{copy.stop}</button>}
    </div>
    <JumpToLatestButton visible={!atBottom} onClick={jumpToLatest} />
    </div>
    {props.readOnly && <p className="msc-teammates-readonly" title={copy.readOnlyHint}><LockKeyhole size={14} aria-hidden="true" />{copy.readOnly}</p>}
    {!props.readOnly && <div className="msc-teammates-foot">
      {quote && <section className="msc-teammates-quote-preview" aria-label={copy.quoteSelected}><blockquote>{quote.text}</blockquote>
        <button type="button" className="msc-btn msc-btn-text" onClick={consumeQuote}>{copy.removeQuote}</button></section>}
      {error && <p className="msc-teammates-status" role="status">{error}</p>}
      {room?.pending && room.pending.actorId !== ownerId && <p role="status">{copy.foreignPending}</p>}
      {props.lessonBusy && <p className="msc-teammates-status">{copy.busyLesson}</p>}
      {room?.pending && <div className="msc-teammates-actions">
        {!busy && room.pending.actorId === ownerId && <><button type="button" className="msc-btn msc-btn-secondary" onClick={() => void run(true)}>{copy.resume}</button><button type="button" className="msc-btn msc-btn-text" onClick={() => void run(true, true)}>{copy.retry}</button></>}
        <button type="button" className="msc-btn msc-btn-ghost" onClick={() => void stop()}><Square size={14} />{room.pending.actorId === ownerId ? copy.stop : copy.discardImported}</button>
      </div>}
      {room?.pending && !ownRound ? null : !ids.length ? props.noMembers : groupLocked ? <p className="msc-teammates-locked" role="note">
        <LockKeyhole size={14} aria-hidden="true" /><span>{copy.groupLocked}</span>
        <button type="button" className="msc-btn msc-btn-text" onClick={() => navigate(pathForTab("subscription"))}>{copy.seePlans}</button></p> : <>
      {(peerOffered || !teacher) && !busy && <div className="msc-teammates-quick">
        {peerOffered && <button type="button" className="msc-btn msc-btn-secondary msc-teammates-peer" disabled={!canPeer} title={copy.keepDiscussingHint}
          onClick={() => void run(false, false, undefined, true)}><MessagesSquare size={16} aria-hidden="true" />{copy.keepDiscussing}</button>}
        {/* The teacher is not in this chat: one tap addresses it, the message then goes to the teacher. */}
        {!teacher && <button type="button" className="msc-btn msc-btn-text msc-teammates-ask-teacher" disabled={busy} title={copy.askTeacherHint}
          onClick={() => { const mention = `@${teacherNow.name} `; setInput(previous => previous.startsWith(mention) ? previous : `${mention}${previous}`); inputRef.current?.focus(); }}>
          <GraduationCap size={16} aria-hidden="true" />{copy.askTeacher}</button>}
      </div>}
      {images.length > 0 && <div className="msc-teammates-attachments"><ImagePreviewStrip prepareUploads images={images} compact label={copy.attachedImage}
        onRemove={index => setImages(previous => previous.filter((_, at) => at !== index))} /></div>}
      {queued && <p className="msc-teammates-queued" role="status"><span>{queueStage === "received" ? copy.queuedReceived(queued.text || copy.imageOnly, queued.images.length) : copy.queued(queued.text || copy.imageOnly, queued.images.length)}</span>
        <button type="button" className="msc-btn msc-btn-text" onClick={restoreQueued}>{copy.cancelQueued}</button></p>}
      {!queued && (queueStage === "sending" || queueStage === "delivered") && <p className="msc-teammates-status" role="status">{queueStage === "sending" ? copy.queuedSending : copy.queuedDelivered}</p>}
      <form className="msc-teammates-composer" onSubmit={event => { event.preventDefault(); submit(); }}>
        {mentionChoices.length > 0 && <ul className="msc-mention-picker" role="listbox" aria-label={copy.mentionList}>
          {mentionChoices.map((choice, index) => <li key={choice.id} role="option" aria-selected={index === Math.min(mentionAt, mentionChoices.length - 1)}>
            <button type="button" tabIndex={-1} onMouseDown={event => event.preventDefault()} onClick={() => pickMention(choice)} data-speaker={choice.id} data-speaker-slot={slot(choice.id)}>
              <SpeakerBadge id={choice.id} name={choice.name} gender={genderOf(choice.id)} />{choice.name}</button></li>)}
        </ul>}
        {canUploadImages
          ? <label className={`msc-btn msc-btn-ghost msc-teammates-image${imageBusy ? " is-disabled" : ""}`} role="button" tabIndex={imageBusy ? -1 : 0}
              aria-disabled={imageBusy || undefined} aria-label={cc.addImage} title={cc.addImage} onKeyDown={activateHiddenFileInput}>
              {imageBusy ? <Loader2 size={16} className="msc-spin" aria-hidden="true" /> : <ImagePlus size={16} aria-hidden="true" />}
              <input type="file" accept="image/*" multiple className="msc-visually-hidden" tabIndex={-1} disabled={imageBusy}
                onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ""; void addImages(files); }} />
            </label>
          : <button type="button" className="msc-btn msc-btn-ghost msc-teammates-image" disabled aria-label={cc.upgradeForImages} title={cc.upgradeForImages}><LockKeyhole size={16} aria-hidden="true" /></button>}
        {/* The same online choice as the solve page, named for who goes online here; hidden on free plans. */}
        <SearchToggle label={ids.length === 1 && ids[0] === "teacher" ? searchCopy.teacherLabel : searchCopy.mateLabel} />
        <VoiceInputButton value={input} onChange={setInput} label={copy.voice} />
        <label className="msc-visually-hidden" htmlFor="teammate-input">{props.context === "solve" ? copy.mentionPlaceholder : props.placeholder}</label>
        <textarea id="teammate-input" ref={inputRef} className={`msc-textarea${imeComposing ? ` ${IME_COMPOSING_CLASS}` : ""}`} value={input} maxLength={TEAMMATE_LIMITS.question} placeholder={props.context === "solve" ? copy.mentionPlaceholder : props.placeholder}
          rows={1} aria-autocomplete="list" onChange={event => { setInput(event.target.value); trackCaret(event.target); }}
          onCompositionStart={() => setImeComposing(true)} onCompositionEnd={() => setImeComposing(false)}
          onSelect={event => trackCaret(event.currentTarget)} onBlur={() => setMentionClosed(mention?.start ?? -1)} onFocus={() => setMentionClosed(-1)}
          onKeyDown={event => {
            if (mentionChoices.length) {
              const at = Math.min(mentionAt, mentionChoices.length - 1);
              if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setMentionAt((at + (event.key === "ArrowDown" ? 1 : mentionChoices.length - 1)) % mentionChoices.length); return; }
              if (event.key === "Escape") { event.preventDefault(); setMentionClosed(mention!.start); return; }
              if (event.key === "Tab" || isSubmitEnter(event)) { event.preventDefault(); pickMention(mentionChoices[at]); return; }
            }
            if (isSubmitEnter(event)) { event.preventDefault(); submit(); }
          }}
          onPaste={event => { const files = canUploadImages ? imageFilesFromClipboard(event.clipboardData) : []; if (files.length) { event.preventDefault(); void addImages(files); } }} />
        <button type="submit" className="msc-btn msc-btn-primary" aria-label={busy ? copy.queueSend : copy.send} title={busy ? copy.queueSend : undefined}
          disabled={busy ? imageBusy || hasUnreadyDraftImages(images) || (!input.trim() && !images.length) : !canSend || (!input.trim() && !images.length)}><Send size={16} /></button>
      </form></>}
    </div>}
    </>}
  </section></ReplyQuoteProvider>;
}

type Speaker = TeammateId | "teacher";

const LOG_PAGE = 100;

/** Where the next reply will appear: who is answering and what they are doing (reading the pictures, thinking, writing),
 * like the start of their message; in a group, also the speaking order with each one's state and who is next. */
function LiveStrip({ round, name, slot, gender }: { round: LiveRound; name: (id: string) => string; slot: (id: unknown) => number | undefined; gender: (id: string) => TeammateGender | undefined }) {
  const states = liveStates(round), active = states.find(item => !["waiting", "done", "passed"].includes(item.state)), next = states.find(item => item.state === "waiting");
  return <div className="msc-teammates-live" role="status" aria-label={copy.liveRound} data-speaker={active?.id} data-speaker-slot={active ? slot(active.id) : undefined}>
    {round.asking ? <span className="msc-teammates-live-now"><BounceDots motion="chat" /><span>{copy.liveAsking(name(round.asking.from), name(round.asking.to))}</span></span>
      : active && <span className="msc-teammates-live-now">
      {/* While the reply streams, its own header above already shows who it is. */}
      {!round.previewing && <SpeakerBadge id={active.id} name={name(active.id)} gender={gender(active.id)} state="speaking" />}
      <span>{active.state === "writing" ? copy.liveWriting(name(active.id)) : active.state === "recalling" ? copy.liveRecalling(name(active.id)) : active.state === "reading" ? copy.liveReading(name(active.id)) : copy.liveThinking(name(active.id))}</span>
      <BounceDots motion="chat" /></span>}
    {states.length > 1 && <span className="msc-teammates-live-round">
      <ol className="msc-teammates-live-order">
        {states.map(({ id, state }, at) => <li key={`${id}-${at}`} data-live-state={state} data-speaker={id} data-speaker-slot={slot(id)} title={name(id)}>
          <SpeakerBadge id={id} name={name(id)} gender={gender(id)} /></li>)}
      </ol>
      {next && <span className="msc-teammates-live-next">{copy.liveNext(name(next.id))}</span>}
    </span>}
  </div>;
}
