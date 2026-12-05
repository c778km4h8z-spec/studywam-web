import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { syncServerRounds } from "./serverRound.ts";
import { teammatesCopy } from "../copy/teammates.ts";
import { TEAMMATES_ROOM_CHANGED } from "../localStudyStorage.ts";
import { useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router-dom";
import { ChevronLeft, MessagesSquare, Pencil, Settings, UserPlus, Users } from "lucide-react";
import { multiplayerCopy } from "../copy/multiplayer.ts";
import { useHomeCreateRegistry } from "../app/homeCreate.tsx";
import type { ActionMenuItem } from "../ui/ActionMenu.tsx";
import SectionHead from "./SectionHead.tsx";
import LimitNotice from "./LimitNotice.tsx";
import RoomListSection from "../multiplayer/RoomListSection.tsx";
import RoomsPane from "../multiplayer/RoomsPane.tsx";
import RoomView from "../multiplayer/RoomView.tsx";
import { useAuth } from "../auth/AuthContext.tsx";
import { BOT_PROFILE_LIMITS, type TeacherBotProfile } from "../../shared/botProfiles.ts";
import { memorySettingsFromMetadata } from "../../shared/memorySettings.ts";
import { TEAMMATE_ROSTER_MAX } from "../../shared/teammateIds.ts";
import { FREE_TEAMMATE_LIMIT, type TeammateClassroom } from "../../shared/teammates.ts";
import { TEAMMATE_GROUP_LIMITS, pairOf, addRosterGroup, newMateId, randomGender, forgetRosterMemory, removeRosterGroup, removeRosterMember, updateRosterGroup, updateRosterMember,
  memberAptitude, memberGender, type TeammateConversationTarget, type TeammateGroup, type TeammateMember, type TeammateRoster } from "../../shared/teammateRoster.ts";
import { useTeacherProfile } from "./teacherProfile.ts";
import { resolveMateLook, type MateLook } from "../../shared/mateLook.ts";
import MateLookPicker from "./MateLookPicker.tsx";
import { pathForTab } from "../navigation.ts";
import { teammatesPageCopy as copy } from "../copy/teammatesPage.ts";
import { homeCopy } from "../copy/home.ts";
import MathText from "../ui/MathText.tsx";
// Only the text: a list preview has no room for a diagram (the raw reply projector stays in the API boundary).
import { extractDiagram } from "../../shared/diagramSpec.ts";
import SpeakerBadge from "./SpeakerBadge.tsx";
import TeammateChat from "./TeammateChat.tsx";
import TeammateMemberEditor, { aptitudeLabel, genderLabel } from "./TeammateMemberEditor.tsx";
import type { TeammateGender } from "../../shared/teammateIds.ts";
import { deleteTeammateConversation, ensureTeammateConversation, readTeammateConversation, rosterTargets } from "./teammateConversation.ts";
import { addTeammateWithLook, readRoster, saveRoster, useRoster } from "./rosterStorage.ts";
import { useTeammateGroupsAllowed } from "./useTeammateGroupsAllowed.ts";
import { HOME_SINGLE_COLUMN_QUERY, PAGE_SINGLE_COLUMN_QUERY, backAction, isMatesPaneState, locationReaction, openNavigation } from "./paneHistory.ts";
import { HomePaneBackProvider } from "../home/homePaneBack.tsx";
import { useRootFlag } from "../app/rootFlags.ts";
import "./teammatesPage.css";

type Pane = { kind: "chat"; target: TeammateConversationTarget } | { kind: "add" } | { kind: "edit"; id: string }
  | { kind: "group"; id?: `grp-${string}` }
  /** Multiplayer (docs/MULTIPLAYER_PLAN.md, batch 5): the rooms list with its forms, or one room. */
  | { kind: "rooms"; join?: string } | { kind: "room"; id: string }
  /** No group and no teammate yet. The list already shows the empty state; this pane does not open the teacher. */
  | { kind: "empty" }
  /** Home only (F20 H1): the teacher conversation handed in as `home.pane`. */
  | { kind: "teacher" };
const ROOM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** A conversation this page may open. The solo teacher chat stays stored; the list does not open it. */
function isPageTarget(value: string | null, roster: TeammateRoster): value is TeammateConversationTarget {
  if (!value || value === "teacher") return false;
  return roster.members.some(member => member.id === value) || (roster.groups || []).some(group => group.id === value)
    || Boolean(pairOf(value)?.every(id => id === "teacher" || roster.members.some(member => member.id === id)));
}

/** The first group chat, or the first teammate when there is no group. */
function firstListedChat(roster: TeammateRoster): TeammateConversationTarget | null {
  return (roster.groups || [])[0]?.id || roster.members[0]?.id || null;
}

/** `?with=` opens that conversation. Anything else, including `teacher`, opens the first group or teammate, or the empty state. */
function listedOrEmpty(roster: TeammateRoster, requested: string | null): Pane {
  if (isPageTarget(requested, roster)) return { kind: "chat", target: requested };
  const first = firstListedChat(roster);
  return first ? { kind: "chat", target: first } : { kind: "empty" };
}

type Face = { key: string; name: string; speaker?: string; slot?: number; gender?: TeammateGender };

/**
 * Home (F20 H1) is this chat app with the teacher as the first row. The teacher conversation is not rendered by this page:
 * the caller hands it in as `pane`, and it stays mounted (only hidden) while another conversation is open, so switching
 * to a teammate and back loses nothing.
 */
export type HomeTeacher = {
  pane: ReactNode;
  /** The page heading (the app's name for this page). */
  title: string;
  /** Second line of the teacher row. */
  preview: string;
  /** Reviews due today, shown as a badge on the teacher row. */
  dueCount: number;
  /** Phones: open the teacher straight away instead of the list (a session is already in progress). */
  startOpen: boolean;
  /** A review round is active; unlike ordinary teacher activity, starting one returns from a teammate pane to the teacher. */
  reviewActive: boolean;
  /**
   * Id of the teacher session now loaded in the pane (empty for a fresh one). A new non-empty value means a conversation was just
   * opened (from the drawer's "Recent" or the history page), so a teacher pane covered by the phone list comes to the front.
   */
  sessionKey?: string;
  /**
   * Told whenever the teacher conversation is on screen or hidden behind a teammate, group or room. The route is `solve` either
   * way, so this is how the app knows to stop counting study time and polling check jobs for a pane nobody is looking at.
   * Told "visible" again when this page goes away.
   */
  onTeacherVisibleChange?: (visible: boolean) => void;
};

/** The `with` / `join` / `room` query parameters name the open conversation; everything else in the address stays. */
const SELECTION_PARAMS = ["with", "join", "room"] as const;

/** Teammates as a chat app: group chats the learner puts together, and one private chat per teammate. */
export default function TeammatesPage() {
  const { user } = useAuth();
  const ownerId = user?.id || "";
  return ownerId ? <TeammatesWorkspace key={ownerId} ownerId={ownerId} /> : null;
}

/** The list and the open conversation. With `home` it is the home page: the teacher is the first row and the default pane. */
export function TeammatesWorkspace({ ownerId, home }: { ownerId: string; home?: HomeTeacher }) {
  const roster = useRoster(ownerId), teacher = useTeacherProfile(ownerId);
  const members = roster.members, groups = roster.groups || [];
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const requested = params.get("with");
  // An invite link (?join=CODE) or a room (?room=ID) opens multiplayer; otherwise a conversation.
  const joinParam = params.get("join") || undefined, roomParam = params.get("room");
  // The pane the address names (also what back / forward restores).
  const paneFromUrl = (): Pane => joinParam ? { kind: "rooms", join: joinParam } : roomParam && ROOM_ID.test(roomParam) ? { kind: "room", id: roomParam }
    : home ? (isPageTarget(requested, roster) ? { kind: "chat", target: requested } : { kind: "teacher" }) : listedOrEmpty(roster, requested);
  const [pane, setPane] = useState<Pane>(paneFromUrl);
  // Phones show the list first and open one conversation at a time; wide screens show both.
  // A direct teammate, group, or private link opens that chat. ?with=teacher opens the first group or teammate the same way.
  // On home ?with=teacher opens the teacher, and so does a session already in progress.
  const [listOpen, setListOpen] = useState(home
    ? !isPageTarget(requested, roster) && requested !== "teacher" && !home.startOpen && !joinParam && !(roomParam && ROOM_ID.test(roomParam))
    : !isPageTarget(requested, roster) && !(requested === "teacher" && firstListedChat(roster)) && !joinParam && !(roomParam && ROOM_ID.test(roomParam)));
  const { accessToken, refreshSession, user } = useAuth();
  // 「从对话中记下新内容」关闭时，队友的 remember 不写进名单（shared/memorySettings.ts）。
  const remember = memorySettingsFromMetadata(user?.user_metadata).generate;
  const roomAuth = { accessToken, getSession: refreshSession };
  const [actionsHost, setActionsHost] = useState<HTMLElement | null>(null);
  const location = useLocation(), navigationType = useNavigationType();
  // Phones: the list and the open conversation take turns; wide screens show both.
  const narrow = useNarrowScreen(Boolean(home));
  // Back button inside a pane: undo the push that opened it, or (nothing pushed) just show the list.
  const backToList = () => { if (backAction(location.state) === "history") navigate(-1); else setListOpen(true); };
  // The teacher's title row reads this through context; a stable value keeps the whole teacher conversation from re-rendering
  // every time this page does. The handler itself is always the latest backToList.
  const backToListRef = useRef(backToList);
  backToListRef.current = backToList;
  const homePaneBack = useMemo(() => ({ label: copy.backToList, onBack: () => backToListRef.current() }), []);
  const open = (next: Pane) => {
    // From the phone list a pane opens by pushing an entry; switching between panes replaces (see paneHistory.ts).
    const nav = openNavigation({ narrow, listOpen, opensPane: next.kind !== "empty", state: location.state });
    setPane(next); setListOpen(next.kind === "empty");
    // Only the selection parameters change: the rest of the address is not this page's to drop.
    const select = (key?: (typeof SELECTION_PARAMS)[number], value?: string) => setParams(previous => {
      const kept = new URLSearchParams(previous);
      for (const name of SELECTION_PARAMS) kept.delete(name);
      if (key && value) kept.set(key, value);
      return kept;
    }, { replace: nav.replace, state: nav.state });
    if (next.kind === "chat") select("with", next.target);
    if (next.kind === "room") select("room", next.id);
    if (next.kind === "rooms" || next.kind === "empty" || next.kind === "teacher") select();
    // "Add teammate" / "new group" from the phone list (the "+" menu or a heading's "+") have no parameter of their own, but still must push an
    // entry so the back key returns to the list. Switching between panes that are already open keeps replacing (nav.replace).
    if ((next.kind === "add" || next.kind === "group" || next.kind === "edit") && !nav.replace) select();
  };
  // Where a conversation that went away lands: on home the teacher, otherwise the first group or teammate, or the empty state.
  const landing = (): Pane => {
    const first = firstListedChat(roster);
    return home ? { kind: "teacher" } : first ? { kind: "chat", target: first } : { kind: "empty" };
  };
  // A removed teammate or group falls back to the teacher (home), the first group or teammate, or the empty state.
  const ids = [...members.map(member => member.id), ...groups.map(group => group.id)].join(",");
  useEffect(() => {
    if (pane.kind === "empty") {
      const first = firstListedChat(roster);
      if (first) setPane({ kind: "chat", target: first });
      return;
    }
    const missing = pane.kind === "chat" && !isPageTarget(pane.target, roster) || pane.kind === "edit" && !members.some(member => member.id === pane.id)
      || pane.kind === "group" && Boolean(pane.id) && !groups.some(group => group.id === pane.id);
    if (!missing) return;
    const next = landing();
    setPane(next);
    if (next.kind === "empty") setListOpen(true);
  }, [ids]);
  // Home only. The teacher conversation lives on after it is hidden. A review round starting, or a teacher session opening while
  // its phone list covers it, brings the teacher pane forward. The app's "Home" / "New chat" buttons navigate to
  // the bare address and so clear the selection parameter this page set.
  const attention = Boolean(home?.startOpen), selection = SELECTION_PARAMS.map(name => params.get(name) || "").join("|");
  const reviewActive = Boolean(home?.reviewActive);
  const sessionKey = home?.sessionKey || "";
  const previousAttention = useRef(attention), previousReviewActive = useRef(reviewActive), previousSelection = useRef(selection), previousSession = useRef(sessionKey);
  // Back / forward and a primary-navigation click arrive as a new location key; the address alone may not have changed.
  const previousKey = useRef(location.key), handledByLocation = useRef(false);
  useEffect(() => {
    if (previousKey.current === location.key) return;
    previousKey.current = location.key;
    const reaction = locationReaction({ navType: navigationType, state: location.state, home: Boolean(home), narrow });
    handledByLocation.current = reaction.kind !== "none";
    if (reaction.kind === "reset") {
      if (reaction.teacher) setPane({ kind: "teacher" });
      if (reaction.list !== undefined) setListOpen(reaction.list);
    } else if (reaction.kind === "restore") {
      setPane(paneFromUrl());
      if (reaction.list !== undefined) setListOpen(reaction.list);
    }
  }, [location.key]);
  useEffect(() => {
    const wasAttentive = previousAttention.current, wasReviewActive = previousReviewActive.current, before = previousSelection.current;
    const sessionBefore = previousSession.current;
    previousAttention.current = attention; previousReviewActive.current = reviewActive; previousSelection.current = selection; previousSession.current = sessionKey;
    // A location change already handled above is consumed once; later changes (a session starting) are handled here again.
    const handled = handledByLocation.current;
    handledByLocation.current = false;
    if (!home || handled) return;
    // Another conversation was opened in the teacher pane: a new, non-empty session id (not "+", not the same one continuing).
    const opened = Boolean(sessionKey) && sessionKey !== sessionBefore;
    if (pane.kind === "teacher") {
      // Selected but covered by the phone list: bring it to the front (pushes one entry, so Back returns to the list).
      if (listOpen && narrow && ((attention && !wasAttentive) || opened)) open({ kind: "teacher" });
      return;
    }
    const cleared = before !== selection && !params.get("with") && !joinParam && !roomParam && ["chat", "room", "edit", "add", "group"].includes(pane.kind);
    // Return from an explicitly selected pane only when a review starts or the selection is cleared.
    if ((reviewActive && !wasReviewActive) || cleared) open({ kind: "teacher" });
  }, [attention, reviewActive, selection, sessionKey, location.key]);
  // With the list showing on a phone, the teacher pane is not on screen even though it is the selected pane.
  const teacherVisible = !home || (pane.kind === "teacher" && !(listOpen && narrow));
  const teacherVisibleChange = useRef(home?.onTeacherVisibleChange);
  teacherVisibleChange.current = home?.onTeacherVisibleChange;
  useEffect(() => { teacherVisibleChange.current?.(teacherVisible); }, [teacherVisible]);
  useEffect(() => () => teacherVisibleChange.current?.(true), []);
  const matesListRef = useRef<HTMLElement>(null);
  const [previews, updatePreview] = usePreviews(ownerId, roster, matesListRef);
  const store = (change: (roster: TeammateRoster) => TeammateRoster) => saveRoster(ownerId, change(readRoster(ownerId)));
  const remove = async (member: TeammateMember) => {
    if (!window.confirm(copy.confirmRemove(member.name))) return;
    const before = readRoster(ownerId), after = removeRosterMember(before, member.id);
    // Its own chat, the groups it leaves too small, and its private conversations (with pictures) go with it.
    const dropped = rosterTargets(before).filter(target => !rosterTargets(after).includes(target));
    store(current => removeRosterMember(current, member.id));
    for (const target of dropped) await deleteTeammateConversation(ownerId, target).catch(() => {});
  };
  const removeGroup = async (group: TeammateGroup) => {
    if (!window.confirm(copy.confirmDeleteGroup(group.name))) return;
    store(current => removeRosterGroup(current, group.id));
    await deleteTeammateConversation(ownerId, group.id).catch(() => {});
  };
  const full = members.length >= TEAMMATE_ROSTER_MAX, groupsFull = groups.length >= TEAMMATE_GROUP_LIMITS.groups;
  // Free accounts: one teammate and no group chats; the entries lead to the plans instead.
  const paidMates = useTeammateGroupsAllowed();
  const matesLocked = !paidMates && members.length >= FREE_TEAMMATE_LIMIT;
  const toPlans = () => navigate(pathForTab("subscription"));
  // Limits are explained when the learner asks to add something (a small dialog), never as standing text in the list.
  const [limit, setLimit] = useState<{ message: string; plans: boolean } | null>(null);
  const create = (kind: "add" | "group" | "rooms") => {
    if (kind === "rooms") { open({ kind: "rooms" }); return; }
    if (kind === "add") {
      if (matesLocked) setLimit({ message: copy.moreMatesLocked, plans: true });
      else if (full) setLimit({ message: copy.full(TEAMMATE_ROSTER_MAX), plans: false });
      else open({ kind: "add" });
      return;
    }
    if (!paidMates) setLimit({ message: copy.groupsLocked, plans: true });
    else if (!members.length) setLimit({ message: copy.needMates, plans: false });
    else if (groupsFull) setLimit({ message: copy.groupsFull(TEAMMATE_GROUP_LIMITS.groups), plans: false });
    else open({ kind: "group" });
  };
  // Home: hand the app's "+" the create menu. It replaces "new topic" while the list is what the learner sees (wide screens, the phone list).
  const createRef = useRef(create);
  createRef.current = create;
  const registerCreate = useHomeCreateRegistry();
  const createItems = useMemo<ActionMenuItem[]>(() => [
    { id: "add", label: copy.add, icon: <UserPlus size={14} aria-hidden="true" />, onSelect: () => createRef.current("add") },
    { id: "group", label: copy.newGroup, icon: <MessagesSquare size={14} aria-hidden="true" />, onSelect: () => createRef.current("group") },
    { id: "rooms", label: multiplayerCopy.newRoomJoin, icon: <Users size={14} aria-hidden="true" />, onSelect: () => createRef.current("rooms") },
  ], []);
  const createActive = !narrow || listOpen;
  useEffect(() => { if (home && registerCreate) registerCreate({ menuActive: createActive, items: createItems }); }, [Boolean(home), createActive]);
  useEffect(() => () => registerCreate?.(null), []);
  const teacherFace: Face = { key: "teacher", name: teacher.name, speaker: "teacher" };
  const memberFace = (member: TeammateMember): Face => ({ key: member.id, name: member.name, slot: members.indexOf(member), gender: memberGender(member) });
  const groupFaces = (group: TeammateGroup) => [...members.filter(member => group.members.includes(member.id)).map(memberFace), ...(group.teacher ? [teacherFace] : [])];
  const nameOf = (id: string) => id === "teacher" ? teacher.name : members.find(member => member.id === id)?.name || "";
  const titleOf = (target: TeammateConversationTarget) => target === "teacher" ? teacher.name
    : pairOf(target) ? pairOf(target)!.map(nameOf).join(" ↔ ")
    : groups.find(group => group.id === target)?.name || members.find(member => member.id === target)?.name || "";
  const faceOf = (id: string) => id === "teacher" ? teacherFace : memberFace(members.find(member => member.id === id)!);
  // Private conversations between teammates and the teacher that have anything in them; the learner reads them.
  const pairs = rosterTargets(roster).filter(target => pairOf(target) && previews[target]);
  const isActive = (target: string) => (pane.kind === "rooms" || pane.kind === "room") && target === "rooms" || pane.kind === "chat" && pane.target === target || pane.kind === "edit" && pane.id === target || pane.kind === "group" && pane.id === target;
  // 样式用的根标记（取代 `.msc-app:has(.msc-mates-page[...])`）：与下面 section 上的 data-view / data-pane 同值。
  const matesView = listOpen ? "list" : "pane";
  const teacherPane = Boolean(home) && pane.kind === "teacher";
  useRootFlag("mates-view", matesView);
  useRootFlag("mates-teacher", teacherPane ? "true" : "false");
  useRootFlag("home-view", home ? matesView : null);
  useRootFlag("home-pane", home ? (teacherPane ? "teacher" : "other") : null);
  return <section className={`msc-mates-page${home ? " msc-home-page" : ""}`} data-view={listOpen ? "list" : "pane"} data-pane={home ? (pane.kind === "teacher" ? "teacher" : "other") : undefined} aria-labelledby="mates-title">
    <nav ref={matesListRef} className="msc-mates-list" aria-label={copy.conversations}>
      <h1 id="mates-title">{home ? home.title : copy.title}</h1>
      {home && <ul className="msc-home-teacher-row">
        <li><ConversationRow active={pane.kind === "teacher"} onClick={() => open({ kind: "teacher" })} title={teacher.name} preview={home.preview} faces={[teacherFace]}
          badge={home.dueCount > 0 ? { count: home.dueCount, label: homeCopy.dueBadge(home.dueCount) } : undefined} /></li>
      </ul>}
      <SectionHead title={copy.groups} addLabel={copy.newGroup} onAdd={() => create("group")} addClass="msc-mates-new-group" active={pane.kind === "group" && !pane.id} />
      {!groups.length && <p className="msc-meta">{copy.noneYet}</p>}
      <ul>
        {groups.map(group => <li key={group.id}><ConversationRow active={isActive(group.id)} onClick={() => open({ kind: "chat", target: group.id })}
          title={group.name} preview={previews[group.id] || copy.groupMeta(group.members.length, group.teacher)} faces={groupFaces(group)} /></li>)}
      </ul>
      <SectionHead title={copy.mates} addLabel={copy.add} onAdd={() => create("add")} addClass="msc-mates-new-mate" active={pane.kind === "add"} />
      {!members.length && <p className="msc-meta">{copy.noneYet}</p>}
      <ul>
        {members.map(member => <li key={member.id}><ConversationRow active={isActive(member.id)}
          onClick={() => open({ kind: "chat", target: member.id })} title={member.name} preview={previews[member.id] || copy.empty} faces={[memberFace(member)]}
          tag={aptitudeLabel(memberAptitude(member))} /></li>)}
      </ul>
      <RoomListSection ownerId={ownerId} auth={roomAuth} activeRoomId={pane.kind === "room" ? pane.id : undefined} newActive={pane.kind === "rooms"}
        refreshKey={pane.kind === "room" ? pane.id : pane.kind} onOpenRoom={id => open({ kind: "room", id })} onNew={() => open({ kind: "rooms" })} />
      {pairs.length > 0 && <>
        <h2 className="msc-mates-section">{copy.privateSection}</h2>
        <ul>
          {pairs.map(target => <li key={target}><ConversationRow active={isActive(target)} onClick={() => open({ kind: "chat", target })}
            title={titleOf(target)} preview={previews[target]} faces={pairOf(target)!.map(faceOf)} /></li>)}
        </ul>
      </>}
    </nav>
    <div className="msc-mates-pane">
      {/* The teacher conversation is mounted for as long as home is, and only hidden while another conversation is open. */}
      {home && <div className="msc-home-teacher" hidden={pane.kind !== "teacher"}>
        {/* The back arrow lives in the teacher's own title row (SolvePage), so it takes no row of its own. */}
        <HomePaneBackProvider value={homePaneBack}>{home.pane}</HomePaneBackProvider>
      </div>}
      {pane.kind !== "chat" && pane.kind !== "room" && pane.kind !== "empty" && pane.kind !== "teacher" && <button type="button" className="msc-mates-back" onClick={backToList}><ChevronLeft size={18} aria-hidden="true" />{copy.backToList}</button>}
      {pane.kind === "empty" && <p className="msc-meta">{copy.emptyMates}</p>}
      {pane.kind === "rooms" && <RoomsPane ownerId={ownerId} auth={roomAuth} members={members} teacher={teacher} joinCode={pane.join} onOpen={id => open({ kind: "room", id })} />}
      {pane.kind === "room" && <RoomView key={pane.id} roomId={pane.id} ownerId={ownerId} auth={roomAuth} remember={remember}
        onBack={() => narrow ? backToList() : open({ kind: "rooms" })} onLeft={() => open({ kind: "rooms" })} />}
      {pane.kind === "add" && <AddTeammate first={!members.length} disabled={full || matesLocked} onAdd={(name, gender, look) => {
        const { member: added } = addTeammateWithLook(ownerId, name, gender, look); // the face previewed is the face the teammate has
        open({ kind: "chat", target: added.id });
      }} />}
      {pane.kind === "group" && <GroupEditor key={pane.id || "new"} members={members} group={groups.find(group => group.id === pane.id)}
        onSave={change => {
          const next = pane.id ? updateRosterGroup(readRoster(ownerId), pane.id, change) : addRosterGroup(readRoster(ownerId), change.name, change.members, change.teacher);
          saveRoster(ownerId, next);
          open({ kind: "chat", target: pane.id || next.groups!.at(-1)!.id });
        }}
        onCancel={() => { const target = pane.id || (home ? null : firstListedChat(roster)); open(target ? { kind: "chat", target } : landing()); }}
        onRemove={pane.id ? () => { const group = groups.find(item => item.id === pane.id); if (group) void removeGroup(group); } : undefined} />}
      {pane.kind === "edit" && (() => {
        const member = members.find(item => item.id === pane.id);
        return member && <TeammateMemberEditor key={member.id} member={member} ownerId={ownerId} slot={members.indexOf(member)}
          onSave={next => store(current => updateRosterMember(current, next))}
          onForget={index => store(current => forgetRosterMemory(current, member.id, index))}
          onRemove={() => void remove(member)} onCancel={() => open({ kind: "chat", target: member.id })} />;
      })()}
      {pane.kind === "chat" && (() => {
        const target = pane.target, group = groups.find(item => item.id === target), pair = pairOf(target);
        const faces = pair ? pair.map(faceOf) : target === "teacher" ? [teacherFace] : group ? groupFaces(group) : members.filter(member => member.id === target).map(memberFace);
        const chatMembers = group ? members.filter(member => group.members.includes(member.id)) : members.filter(member => pair ? pair.includes(member.id) : member.id === target);
        const editLabel = target === "teacher" ? copy.teacherPersona : group ? copy.editGroup : copy.edit;
        return <>
          <header className="msc-mates-chat-head">
            {/* Phones: the back arrow sits in this row, the chat's only header (the app header steps aside). */}
            <button type="button" className="msc-mates-back is-icon" aria-label={copy.backToList} title={copy.backToList} onClick={backToList}><ChevronLeft size={20} aria-hidden="true" /></button>
            <span className="msc-mates-pill"><Faces faces={faces} /><strong>{titleOf(target)}</strong></span>
            {/* One row of actions: the chat's "more" (rendered here by the chat) and this chat's settings. */}
            <span className="msc-mates-chat-actions"><span className="msc-mates-chat-more" ref={setActionsHost} />
              {!pair && <button type="button" className="msc-btn msc-btn-ghost msc-mates-edit" aria-label={editLabel} title={editLabel}
                onClick={() => target === "teacher" ? navigate(`${pathForTab("settings")}#teacher`) : group ? open({ kind: "group", id: group.id }) : open({ kind: "edit", id: target })}>
                {target === "teacher" ? <Settings size={16} /> : <Pencil size={16} />}</button>}</span>
          </header>
          <Conversation key={target} ownerId={ownerId} target={target} title={titleOf(target)} onRoomChange={updatePreview} actionsHost={actionsHost} readOnly={Boolean(pair)} onOpenPrivate={pairTarget => open({ kind: "chat", target: pairTarget })}
            members={chatMembers} teacher={target === "teacher" || group?.teacher || pair?.includes("teacher") ? teacher : null} groupId={group?.id} />
        </>;
      })()}
    </div>
    <LimitNotice message={limit?.message ?? null} onPlans={limit?.plans ? toPlans : undefined} onClose={() => setLimit(null)} />
  </section>;
}

function Faces({ faces }: { faces: readonly Face[] }) {
  return <span className="msc-mates-faces">{faces.slice(0, 4).map(face => <span key={face.key} data-speaker={face.speaker ?? ""} data-speaker-slot={face.slot}><SpeakerBadge id={face.key} name={face.name} gender={face.gender} /></span>)}</span>;
}

/** Name the group, tick any teammates, and choose whether the teacher joins. */
function GroupEditor({ members, group, onSave, onCancel, onRemove }: { members: readonly TeammateMember[]; group?: TeammateGroup;
  onSave: (change: { name: string; members: string[]; teacher: boolean }) => void; onCancel: () => void; onRemove?: () => void }) {
  const [name, setName] = useState(group?.name || ""), [chosen, setChosen] = useState<string[]>(group?.members || []), [teacher, setTeacher] = useState(group?.teacher ?? false);
  const [error, setError] = useState("");
  const valid = Boolean(name.trim()) && chosen.length >= 1 && chosen.length + (teacher ? 1 : 0) >= 2;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    try { onSave({ name, members: members.map(member => member.id).filter(id => chosen.includes(id)), teacher }); } catch { setError(copy.invalid); }
  };
  return <form className="msc-mates-add-form msc-mates-group-form" onSubmit={submit} aria-labelledby="mates-group-title">
    <h2 id="mates-group-title">{group ? copy.editGroup : copy.newGroup}</h2>
    <label className="msc-bot-profile-field" htmlFor="mate-group-name"><span>{copy.groupName}</span>
      <input id="mate-group-name" value={name} maxLength={TEAMMATE_GROUP_LIMITS.name} placeholder={copy.groupNamePlaceholder} autoFocus onChange={event => setName(event.target.value)} /></label>
    <fieldset className="msc-mates-group-members"><legend>{copy.groupMembers}</legend>
      {members.map(member => <label key={member.id} className="msc-mates-check">
        <input type="checkbox" value={member.id} checked={chosen.includes(member.id)} onChange={event => setChosen(previous => event.target.checked ? [...previous, member.id] : previous.filter(id => id !== member.id))} />
        <span data-speaker data-speaker-slot={members.indexOf(member)}><SpeakerBadge id={member.id} name={member.name} gender={memberGender(member)} /></span>{member.name}</label>)}
    </fieldset>
    <label className="msc-mates-check msc-mates-with-teacher"><input id="mate-group-teacher" type="checkbox" checked={teacher} onChange={event => setTeacher(event.target.checked)} />{copy.withTeacher}</label>
    <p className="msc-meta">{copy.groupRule}</p>
    {error && <p role="alert">{error}</p>}
    <div className="msc-mates-editor-actions">
      <button type="submit" className="msc-btn msc-btn-primary" disabled={!valid}>{copy.save}</button>
      <button type="button" className="msc-btn msc-btn-text" onClick={onCancel}>{copy.cancel}</button>
      {onRemove && <button type="button" className="msc-btn msc-btn-text msc-mates-remove" onClick={onRemove}>{copy.deleteGroup}</button>}
    </div>
  </form>;
}

function ConversationRow({ active, onClick, title, preview, faces, tag, badge }: { active: boolean; onClick: () => void; title: string; preview: string; faces: readonly Face[]; tag?: string;
  /** A count on the right, with the sentence a screen reader says for it. */
  badge?: { count: number; label: string } }) {
  return <button type="button" className={`msc-mates-row${active ? " is-active" : ""}`} aria-current={active ? "true" : undefined} onClick={onClick}>
    <Faces faces={faces} />
    <span className="msc-mates-row-copy"><strong>{title}</strong><small>{tag && <span className="msc-mates-tag">{tag}</span>}{preview}</small></span>
    {badge && <span className="msc-mates-badge" role="img" aria-label={badge.label}>{badge.count}</span>}
  </button>;
}

export function AddTeammate({ first, disabled, slot, onAdd }: { first: boolean; disabled: boolean; slot?: number; onAdd: (name: string, gender: TeammateGender, look: MateLook) => void }) {
  const [name, setName] = useState(""), [error, setError] = useState(""), [gender, setGender] = useState<TeammateGender | "random">("random");
  // The new member's id does not exist yet, so a temporary seed draws the default face; "random" gender is rolled up front so the
  // preview and the created teammate agree. Whatever face is showing when the teammate is created is saved under the real id.
  const [seed] = useState(() => newMateId([])), [rolled] = useState(() => randomGender()), [picked, setPicked] = useState<MateLook | null>(null);
  const actual: TeammateGender = gender === "random" ? rolled : gender;
  const look = resolveMateLook(seed, actual, picked ?? undefined);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    try { onAdd(name, actual, look); setName(""); setError(""); } catch { setError(copy.invalid); }
  };
  return <form className="msc-mates-add-form" onSubmit={submit} aria-labelledby="mates-add-title">
    <h2 id="mates-add-title">{first ? copy.addFirst : copy.add}</h2>
    <label htmlFor="mate-new-name" className="msc-visually-hidden">{copy.name}</label>
    <div className="msc-mates-add-row">
      <input id="mate-new-name" value={name} maxLength={BOT_PROFILE_LIMITS.name} placeholder={copy.namePlaceholder} disabled={disabled} autoFocus onChange={event => setName(event.target.value)} />
      <button type="submit" className="msc-btn msc-btn-primary" disabled={disabled || !name.trim()}>{copy.create}</button>
    </div>
    <fieldset className="msc-mates-gender" disabled={disabled} aria-describedby="mate-new-gender-hint">
      <legend>{copy.gender}</legend>
      {(["male", "female", "random"] as const).map(value => <label key={value} className="msc-mates-check">
        <input type="radio" name="mate-new-gender" value={value} checked={gender === value} onChange={() => setGender(value)} />{genderLabel(value)}</label>)}
      <small id="mate-new-gender-hint">{copy.genderHint}</small>
    </fieldset>
    <MateLookPicker look={look} gender={actual} name={name.trim() || copy.namePlaceholder} slot={slot} onChange={setPicked} />
    {error && <p role="alert">{error}</p>}
  </form>;
}

const renderMessageText = (text: string) => <MathText text={text} />;

/** Opens (and on first use creates) the stored conversation, then hands it to the shared chat. */
function Conversation({ ownerId, target, title, members, teacher, groupId, onRoomChange, actionsHost, readOnly, onOpenPrivate }: { ownerId: string; target: TeammateConversationTarget; title: string;
  members: readonly TeammateMember[]; teacher: TeacherBotProfile | null; groupId?: string; actionsHost: HTMLElement | null; readOnly?: boolean; onOpenPrivate: (target: `dm:${string}`) => void;
  onRoomChange: (target: TeammateConversationTarget, room: TeammateClassroom | null) => void }) {
  const [sessionId, setSessionId] = useState(""), [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void ensureTeammateConversation(ownerId, target, title).then(result => { if (live) setSessionId(result.sessionId); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [ownerId, target]);
  if (failed) return <p className="msc-teammates-status" role="status">{copy.loadFailed}</p>;
  return <TeammateChat sessionId={sessionId} members={members} teacher={teacher} groupId={groupId} problem="" lesson={[]} subject="general" lessonBusy={false} context="page"
    placeholder={groupId ? copy.messageAll : copy.messageTo(title)} renderText={renderMessageText} onRoomChange={room => onRoomChange(target, room)} actionsHost={actionsHost} readOnly={readOnly} onOpenPrivate={onOpenPrivate} />;
}

// A conversation with a reply in progress says so in the list.
// A reply that is only a diagram still previews (and keeps a private conversation in the list).
const previewText = (room: TeammateClassroom | null) => {
  if (room?.pending) return teammatesCopy.replying;
  const last = room?.messages.at(-1)?.text || "";
  const text = extractDiagram(last).map(part => part.kind === "text" ? part.text : " ").join("").replace(/\s+/g, " ").trim().slice(0, 60);
  return text || (last ? teammatesCopy.diagramOnly : "");
};


/** Whether the phone layout (one of the list and the conversation at a time) applies right now; follows the window. */
function useNarrowScreen(home: boolean): boolean {
  const breakpoint = home ? HOME_SINGLE_COLUMN_QUERY : PAGE_SINGLE_COLUMN_QUERY;
  const query = () => (typeof window !== "undefined" ? window.matchMedia?.(breakpoint) : undefined);
  const [narrow, setNarrow] = useState(() => Boolean(query()?.matches));
  useEffect(() => {
    const media = query();
    if (!media) return undefined;
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [breakpoint]);
  return narrow;
}

/** Last message of each conversation for the list: read once, then updated by the open chat. */
function usePreviews(
  ownerId: string,
  roster: TeammateRoster,
  listRef?: RefObject<HTMLElement | null>,
): [Record<string, string>, (target: TeammateConversationTarget, room: TeammateClassroom | null) => void] {
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const { accessToken, refreshSession, user } = useAuth();
  const remember = memorySettingsFromMetadata(user?.user_metadata).generate;
  const targets = rosterTargets(roster);
  const key = targets.join(",");
  const listRefStable = listRef;
  const applyPreviews = (build: (previous: Record<string, string>) => Record<string, string>) => {
    const list = listRefStable?.current;
    const scrollTop = list?.scrollTop ?? 0;
    setPreviews((previous) => build(previous));
    if (!list || scrollTop <= 0) return;
    const restore = () => {
      if (listRefStable?.current === list) list.scrollTop = scrollTop;
    };
    restore();
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(restore);
    }
  };
  useEffect(() => {
    let live = true;
    const load = () => void Promise.all(targets.map(async target => [target, previewText(await readTeammateConversation(ownerId, target).catch(() => null))] as const))
      .then(entries => { if (live) applyPreviews(() => Object.fromEntries(entries)); });
    load();
    // Rounds the server ran while the learner was away come into their conversations, then the list shows them.
    if (accessToken) void syncServerRounds(ownerId, { accessToken, getSession: refreshSession }, { remember }).then(() => { if (live) load(); });
    // Conversations merged from another device update the list too.
    const onChange = (event: Event) => { if ((event as CustomEvent).detail?.ownerId === ownerId) load(); };
    window.addEventListener(TEAMMATES_ROOM_CHANGED, onChange);
    return () => { live = false; window.removeEventListener(TEAMMATES_ROOM_CHANGED, onChange); };
  }, [ownerId, key]);
  return [previews, (target, room) => applyPreviews((previous) => ({ ...previous, [target]: previewText(room) }))];
}
