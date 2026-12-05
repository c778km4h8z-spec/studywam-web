import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { mount, window, type Mounted } from "./support-dom.ts";
import { MemoryRouter } from "react-router-dom";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
import { type TeammateClassroom } from "../shared/teammates.ts";
import type { TeammateChatProps } from "../src/teammates/TeammateChat.tsx";
import type { TeammateMember } from "../shared/teammateRoster.ts";
import type { CompressedStudyImage } from "../src/images/imageCompression.ts";
import { teammatesCopy } from "../src/copy/teammates.ts";
import { roundJob } from "./support-teammate-round.ts";

type Gate<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: Error) => void };
function gate<T>(): Gate<T> { let resolve!: Gate<T>["resolve"], reject!: Gate<T>["reject"]; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const member: TeammateMember = { id: "mate-0000a001", role: "classmate", name: "Annie", personality: "", speakingStyle: "", baseline: "", strengths: "", weaknesses: "", learningPace: "" };
const image = (id: string): CompressedStudyImage => ({ base64: id, dataUrl: `data:image/png;base64,${id}`, mediaType: "image/png", blob: new Blob([id]) });
let owner = "owner", selected = [image("first")], rooms = new Map<string, TeammateClassroom>(), writes = 0;
let saveGate: Gate<void> | null = null, readGate: Gate<TeammateClassroom | null> | null = null, fetchGate: Gate<any> | null = null;
const observers: Array<Gate<void>> = [], submissions: any[] = [], saved: any[] = [];
class Unavailable extends Error {}
let server = false, handed = false, failSave = false;
const stopRequests: boolean[] = [], polls: Array<Gate<void>> = [];
const roomFor = (sessionId: string) => rooms.get(sessionId) || null;
const loaded = await loadRuntimeHook<React.ComponentType<TeammateChatProps>>("src/teammates/TeammateChat.tsx", {
  "src/auth/AuthContext.tsx": { useAuth: () => ({ user: { id: owner }, accessToken: "test-token", refreshSession: async () => ({ access_token: "test-token" }) }) },
  "src/study/StudyDataProvider.tsx": { useStudyData: () => ({ refreshLocalStudyData: async () => {}, isCurrentOwner: (id: string) => id === owner }) },
  "src/account/EntitlementProvider.tsx": { useEntitlement: () => ({ canUploadImages: true, allFreeMode: true }) },
  "src/teammates/useTeammateGroupsAllowed.ts": { useTeammateGroupsAllowed: () => true },
  "src/teammates/rosterStorage.ts": { useRoster: () => ({ version: 1, members: [member] }), readRoster: () => ({ version: 1, members: [member] }) },
  "src/teammates/teacherProfile.ts": { useTeacherProfile: () => ({ id: "teacher", role: "teacher", name: "Teacher", personality: "", speakingStyle: "", teachingStyle: "" }) },
  "src/images/useImageDraftPreparation.ts": { useImageDraftPreparation: () => async (_files: File[], setter: any) => { setter((previous: any[]) => [...previous, ...selected]); return { isCurrent: () => true, dropped: false, errors: [] }; } },
  "src/solve/conversationParts.tsx": { ImagePreviewStrip: ({ images }: any) => React.createElement("span", { "data-draft-images": images.length }) },
  "src/teammates/discussionArchive.ts": { ensureDiscussionArchive: async () => undefined },
  "src/teammates/teammateImages.ts": {
    saveTeammateImages: async (...args: any[]) => { saved.push(args); if (saveGate) await saveGate.promise; if (failSave) throw new Error("save failed"); },
    readTeammateImages: async (_owner: string, _session: string, id: string) => saved.find(args => args[2] === id)?.[3] || [],
    teammateImageBlocks: async (images: any[]) => images.map(() => ({ type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } })),
  },
  "src/localStudyStorage.ts": {
    readHistorySessionRaw: async () => ({}),
    updateTeammateClassroom: async (_owner: string, session: string, _previous: unknown, update: any) => { writes++; const next = update(roomFor(session)); rooms.set(session, next); return next; },
  },
  "src/teammates/teammateConversation.ts": { readTeammateConversation: async () => null },
  "src/teammates/classroomRuntime.ts": {
    readClassroom: async ({ sessionId }: any) => readGate ? readGate.promise : roomFor(sessionId),
    stopContribution: async ({ sessionId }: any, room: TeammateClassroom) => { const next = { ...room, pending: undefined }; rooms.set(sessionId, next); return next; },
    beginContribution: async ({ sessionId }: any, room: TeammateClassroom, speaker: any, _question: any, _problem: any, _lesson: any, _quote: any, userMessageId: any) => {
      const next = { ...room, pending: { speaker, actorId: owner, userMessageId, input: "{}" } } as TeammateClassroom; rooms.set(sessionId, next); return next;
    },
    observeContribution: async ({ sessionId, room, signal }: any) => {
      const waiting = gate<void>(); observers.push(waiting);
      const abort = () => waiting.reject(new Error("aborted")); signal.addEventListener("abort", abort, { once: true });
      try { await waiting.promise; } finally { signal.removeEventListener("abort", abort); }
      const next = { ...room, pending: undefined, messages: [...room.messages, { id: crypto.randomUUID(), role: "assistant", speaker: member.id, text: "Answer", at: new Date().toISOString() }] };
      rooms.set(sessionId, next); return next;
    },
  },
  "src/teammates/serverRound.ts": {
    serverRoundFor: () => handed ? { roundId: "server-round" } : null, ServerRoundUnavailable: Unavailable,
    submitServerRound: async (_owner: string, submission: any, blocks: any[]) => { submissions.push({ submission, blocks }); if (!server) throw new Unavailable(); handed = true; return "server-round"; },
    fetchServerRound: async () => fetchGate ? fetchGate.promise : null,
    stopServerRound: async (_id: string, _auth: unknown, afterActive: boolean) => { stopRequests.push(afterActive); return { status: "running" }; },
    forgetServerRound: () => { handed = false; },
    mergeServerRound: async (_owner: string, job: any) => { if (job.status !== "running") handed = false; return roomFor("session"); },
  },
  "src/teammates/liveRound.ts": {
    pauseWhileHidden: async (_ms: number, signal: AbortSignal) => {
      const waiting = gate<void>(); polls.push(waiting);
      const abort = () => waiting.reject(new Error("aborted")); signal.addEventListener("abort", abort, { once: true });
      try { await waiting.promise; } finally { signal.removeEventListener("abort", abort); }
    },
  },
});
// The real voice button subscribes to media queries and root attribute changes.
// Keep these JSDOM browser boundaries local to this composer's fixture.
const previousMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
const previousObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
Object.defineProperty(window, "matchMedia", { configurable: true, value: (media: string) => ({
  media, matches: false, addEventListener() {}, removeEventListener() {},
}) });
Object.defineProperty(globalThis, "MutationObserver", { configurable: true, value: window.MutationObserver });
test.after(async () => {
  try { await loaded.close(); }
  finally {
    if (previousMedia) Object.defineProperty(window, "matchMedia", previousMedia); else Reflect.deleteProperty(window, "matchMedia");
    if (previousObserver) Object.defineProperty(globalThis, "MutationObserver", previousObserver); else Reflect.deleteProperty(globalThis, "MutationObserver");
  }
});
async function setup() {
  owner = "owner"; selected = [image("first")]; rooms = new Map(); writes = 0; saveGate = null; readGate = null; fetchGate = null; observers.length = 0; submissions.length = 0; saved.length = 0; server = false; handed = false; failSave = false; stopRequests.length = 0; polls.length = 0;
  const props: TeammateChatProps = { sessionId: "session", members: [member], context: "page", problem: "", lesson: [], subject: "math", lessonBusy: false, placeholder: "Message", renderText: text => text };
  const view = await mount(() => React.createElement(MemoryRouter, {}, React.createElement(loaded.hook, props)));
  return { view, props };
}
async function select(view: Mounted, next = selected) {
  selected = next;
  const input = view.find('input[type="file"]'); Object.defineProperty(input, "files", { value: [new window.File(["img"], "image.png", { type: "image/png" })], configurable: true });
  await act(async () => input.dispatchEvent(new window.Event("change", { bubbles: true })));
}
async function text(view: Mounted, value: string) {
  const input = view.find("textarea") as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new window.Event("input", { bubbles: true })); });
}
async function settle(view: Mounted) { await view.rerender(); }
const send = (view: Mounted) => view.click('button[type="submit"]');
const stop = (view: Mounted) => view.click('.msc-teammates-actions button:last-child, .msc-teammates-stop-ask');
const count = (view: Mounted) => Number(view.find('[data-draft-images]').getAttribute('data-draft-images'));

test("real composer queues an image-only payload; next browser turn and server handoff carry its pictures once", async () => {
  const { view } = await setup();
  try {
    await text(view, "first turn"); await send(view); assert.equal(observers.length, 1);
    const queuedImage = image("queued"); await select(view, [queuedImage]);
    assert.equal((view.find('button[type="submit"]') as HTMLButtonElement).disabled, false);
    await send(view); assert.equal(view.findAll('.msc-teammates-attachments').length, 0); assert.match(view.find('.msc-teammates-queued').textContent!, /1/);
    await text(view, "later draft"); await select(view, [image("later")]);
    await act(async () => observers[0].resolve()); await settle(view);
    assert.equal(rooms.get("session")?.messages.filter(m => m.role === "user").length, 2);
    assert.equal(rooms.get("session")?.messages.filter(m => m.role === "user")[1].images, 1);
    assert.equal(saved[0][3][0].blob, queuedImage.blob);
    assert.equal(submissions[1].blocks.length, 1); assert.equal(submissions[1].submission.images, 1);
    assert.equal(observers.length, 2); assert.equal(count(view), 1); assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "later draft");
    await stop(view); assert.equal(count(view), 1, "delivered image must not return");
  } finally { view.unmount(); }
});

test("initial asynchronous save consumes only its frozen picture and text", async () => {
  const { view } = await setup();
  try {
    saveGate = gate<void>(); const first = image("first"); await select(view, [first]); await text(view, "old"); await send(view);
    await text(view, "new text"); await select(view, [image("new")]); assert.equal(count(view), 1);
    await act(async () => saveGate!.resolve()); await settle(view);
    assert.equal(count(view), 1); assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "new text"); assert.equal(saved[0][3].length, 1);
    await stop(view);
  } finally { view.unmount(); }
});

test("stop restores the queue alongside new draft even beyond the send limit, then blocks a new history write", async () => {
  const { view } = await setup();
  try {
    await text(view, "first"); await send(view); await text(view, "q".repeat(1500)); await select(view, [image("q1"), image("q2")]); await send(view);
    await text(view, "n".repeat(900)); await select(view, [image("n1"), image("n2"), image("n3")]); await stop(view);
    assert.equal(count(view), 5); assert.equal((view.find("textarea") as HTMLTextAreaElement).value.length, 2401);
    const previousWrites = writes; await send(view); assert.equal(writes, previousWrites); assert.equal(count(view), 5);
    assert.match(view.find('[role="status"]').textContent!, /4/);
  } finally { view.unmount(); }
});

test("a consumed queue failing before delivery returns its images once, keeping newer input", async () => {
  const { view } = await setup();
  try {
    await text(view, "first"); await send(view); await text(view, "queued"); await select(view, [image("q")]); await send(view);
    await text(view, "new"); await select(view, [image("new")]); failSave = true;
    await act(async () => observers[0].resolve()); await settle(view);
    assert.equal(count(view), 2); assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "queued\nnew");
    assert.equal(rooms.get("session")?.messages.filter(m => m.role === "user").length, 1);
    assert.equal(view.findAll('.msc-teammates-status').some(node => node.textContent === teammatesCopy.queuedSending), false, "a returned draft is no longer sending");
  } finally { view.unmount(); }
});

test("taking back a queue and unmounting before the delayed dispatch cannot send the old payload", async () => {
  const { view, props } = await setup();
  try {
    await text(view, "first"); await send(view); await select(view, [image("q")]); await send(view);
    await view.click('.msc-teammates-queued button'); assert.equal(count(view), 1);
    await act(async () => observers[0].resolve()); await settle(view); assert.equal(writes, 1);
    await text(view, "second"); await send(view); await select(view, [image("next")]); await send(view);
    // A scope switch and round completion occur in the same turn, before the dispatch timer can fire.
    await act(async () => { observers[1].resolve(); props.sessionId = "other"; owner = "different-owner"; });
    await settle(view); assert.equal(rooms.has("other"), false); assert.equal(writes, 2);
    assert.equal((view.find("textarea") as HTMLTextAreaElement).value, ""); assert.equal(view.findAll(".msc-teammates-attachments").length, 0);
  } finally { view.unmount(); }
});


test("a queued image reaches the successful server path without replaying it in the browser", async () => {
  const { view } = await setup();
  try {
    await text(view, "first"); await send(view); await select(view, [image("q")]); await send(view);
    server = true; await act(async () => observers[0].resolve()); await settle(view);
    assert.equal(submissions.length, 2); assert.equal(submissions[1].blocks.length, 1); assert.equal(observers.length, 1);
    assert.equal(rooms.get("session")?.messages.filter(m => m.role === "user").length, 2);
    assert.equal(view.findAll('.msc-teammates-attachments').length, 0);
  } finally { view.unmount(); }
});

test("server failure restores the waiting queue while keeping the already delivered message", async () => {
  const { view } = await setup();
  try {
    server = true; fetchGate = gate<any>(); await text(view, "delivered"); await send(view);
    await text(view, "queued"); await select(view, [image("q")]); await send(view);
    await text(view, "new");
    await act(async () => fetchGate!.resolve({ status: "failed", error: "study_job_invalid", events: [] })); await settle(view);
    assert.equal(count(view), 1); assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "queued\nnew");
    assert.deepEqual(rooms.get("session")?.messages.map(m => m.text), ["delivered"]);
  } finally { view.unmount(); }
});

test("a server cut acknowledgement keeps the real composer queued until GET confirms stopped", async () => {
  const { view } = await setup();
  try {
    server = true; fetchGate = gate<any>(); await text(view, "first"); await send(view);
    await text(view, "correction"); await send(view);
    assert.deepEqual(stopRequests, [true]);
    assert.match(view.find('.msc-teammates-queued').textContent!, new RegExp(teammatesCopy.queuedReceived("correction", 0)));
    assert.equal(submissions.length, 1);
    const running = roundJob({ ids: [member.id] });
    await act(async () => fetchGate!.resolve(running)); await settle(view);
    assert.equal(polls.length, 1); assert.equal(submissions.length, 1);
    assert.equal(rooms.get("session")?.messages.filter(m => m.role === "user").length, 1);
    fetchGate = gate<any>(); await act(async () => polls[0].resolve());
    await act(async () => fetchGate!.resolve({ ...running, status: "stopped" })); await settle(view);
    assert.equal(submissions.length, 2);
    assert.equal(submissions[1].submission.question, "correction");
    assert.equal(observers.length, 0, "server cut never falls back to another old browser task");
  } finally { view.unmount(); }
});

test("taking back a server-side queued correction restores the draft and sends nothing after the cut", async () => {
  const { view } = await setup();
  try {
    server = true; fetchGate = gate<any>(); await text(view, "first"); await send(view);
    await text(view, "correction"); await select(view, [image("q")]); await send(view);
    await text(view, "newer"); await view.click('.msc-teammates-queued button');
    assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "correction\nnewer"); assert.equal(count(view), 1);
    await act(async () => fetchGate!.resolve({ ...roundJob({ ids: [member.id] }), status: "stopped" })); await settle(view);
    assert.deepEqual(stopRequests, [true]); assert.equal(submissions.length, 1);
    assert.equal(view.findAll('.msc-teammates-queued').length, 0);
  } finally { view.unmount(); }
});

test("stop after the queue timer starts but before picture storage completes restores once and never writes the queued message", async () => {
  const { view } = await setup();
  try {
    await text(view, "first"); await send(view); await text(view, "queued"); await select(view, [image("q")]); await send(view);
    saveGate = gate<void>(); await act(async () => observers[0].resolve()); await settle(view);
    assert.equal(saved.length, 1); await stop(view);
    await act(async () => saveGate!.resolve()); await settle(view);
    assert.equal(count(view), 1); assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "queued");
    assert.equal(writes, 1); assert.equal(submissions.length, 1);
  } finally { view.unmount(); }
});

test("queue capacity rejection leaves both queue and later draft intact", async () => {
  const { view } = await setup();
  try {
    await text(view, "first"); await send(view); await text(view, "queued"); await select(view, [image("q1"), image("q2"), image("q3")]); await send(view);
    await text(view, "new"); await select(view, [image("n1"), image("n2")]); await send(view);
    assert.equal(count(view), 2); assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "new"); assert.match(view.find('.msc-teammates-queued').textContent!, /3/);
    await stop(view); assert.equal(count(view), 5); assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "queued\nnew");
  } finally { view.unmount(); }
});

test("the queued quote is frozen while a newly selected lesson quote remains in the later draft", async () => {
  const { view, props } = await setup();
  try {
    await text(view, "first"); await send(view);
    props.lessonQuote = { messageId: "old-reply", text: "old quote" }; props.onConsumeQuote = () => { props.lessonQuote = null; }; await settle(view);
    await text(view, "queued"); await select(view, [image("q")]); await send(view); await settle(view);
    props.lessonQuote = { messageId: "new-reply", text: "new quote" }; await settle(view);
    await act(async () => observers[0].resolve()); await settle(view);
    assert.deepEqual(rooms.get("session")?.messages.filter(m => m.role === "user")[1].quote, { messageId: "old-reply", text: "old quote" });
    assert.equal(view.find('.msc-teammates-quote-preview blockquote').textContent, "new quote");
    await stop(view);
  } finally { view.unmount(); }
});
