import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import type SolvePage from "../src/solve/SolvePage.tsx";
import { mount } from "./support-dom.ts";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";

type Props = React.ComponentProps<typeof SolvePage>;

function propsFor(conversation: Props["conversation"]): Props {
  const noop = () => {};
  const Text = ({ text }: { text: string }) => React.createElement("span", null, text);
  const Button = () => React.createElement("button", null, "Voice");
  return {
    SUBJECTS: { math: { label: "数学" } },
    solveSubject: "math",
    activeEntryId: null,
    localStorageError: "",
    usageCheckError: "",
    conversation,
    usageBlocked: false,
    entitlement: {},
    handleTabChange: noop,
    canUploadImages: true,
    problemImages: [],
    maxImagesThisTurn: 4,
    handleImageSelect: noop,
    setProblemImages: noop,
    imgError: "",
    problemText: "一次函数题",
    setProblemText: noop,
    aiBusy: true,
    onChooseChoice: noop,
    sessionId: "render-count",
    runTurn: noop,
    chatImages: [],
    chatImageBusy: false,
    chatImgError: "",
    handleChatImageSelect: noop,
    setChatImages: noop,
    chatInput: "",
    setChatInput: noop,
    apiError: "",
    apiErrorRefunded: false,
    retryContext: null,
    retryAssistantReply: noop,
    onFinishRedoReview: async () => ({ ok: true }),
    onStopGenerating: noop,
    onToggleSessionCompleted: noop,
    onSelectPendingQuestion: noop,
    onBackToQuestionList: noop,
    onViewFullRedoConversation: noop,
    onLastStoppedAction: noop,
    questionDoneIds: [],
    resetSolve: noop,
    savedMsg: "",
    hasFeature: () => true,
    savingEntry: false,
    setLocalStorageError: noop,
    setLastSavedEntryId: noop,
    setSavingEntry: noop,
    addEntry: async () => null,
    UNCLASSIFIED_TOPIC: "未分类",
    UNFILLED_REASON: "未填写",
    setSavedMsg: noop,
    lastSavedEntryId: null,
    entries: [],
    LocalStudyStorageError: Error,
    UsageBlockedNotice: () => null,
    MathText: Text,
    VoiceInputButton: Button,
    greeting: "晚上好",
    activeSolveSource: "manual",
    onSelectHomeworkIssue: noop,
    onHomeworkFeedback: noop,
  };
}

test("SolvePage: five historical rows render zero times while only the last reply text streams", async () => {
  const homePane = { label: "Back", onBack() {} };
  const renders = new Map<string, number>();
  const loaded = await loadRuntimeHook<typeof SolvePage>("src/solve/SolvePage.tsx", {
    "src/home/homePaneBack.tsx": { useHomePaneBack: () => homePane },
  });
  const history = Array.from({ length: 5 }, (_, index) => [
    { id: `u${index}`, role: "user", displayText: `Question ${index}` },
    { id: `a${index}`, role: "assistant", displayText: `Answer ${index}` },
  ]).flat();
  const props = propsFor([...history,
    { id: "u5", role: "user", displayText: "Continue" },
    { id: "a5", role: "assistant", displayText: "Streaming", choices: { options: [{ label: "First" }, { label: "Second" }] } },
  ]);
  // Deliberately un-memoized text probe: every TurnBody render reaches it.
  props.MathText = ({ text }) => {
    renders.set(text, (renders.get(text) || 0) + 1);
    return React.createElement("span", null, text);
  };
  const h = await mount(() => React.createElement(loaded.hook, props));
  try {
    for (let index = 0; index < 5; index++) assert.ok(renders.get(`Answer ${index}`), `history row ${index} is mounted`);
    renders.clear();
    for (const suffix of [" one", " two", " three"]) {
      props.conversation = props.conversation.map((message, index, all) => index === all.length - 1
        ? { ...message, displayText: `Streaming${suffix}` } : { ...message });
      await h.rerender();
    }
    for (let index = 0; index < 5; index++) assert.equal(renders.get(`Answer ${index}`) || 0, 0);
    assert.equal([" one", " two", " three"].reduce((sum, suffix) => sum + (renders.get(`Streaming${suffix}`) || 0), 0), 3, "the changing row really renders each update");
    assert.match(h.html(), /Streaming three/);

    // Real dependencies must invalidate the callback: latest-choice liveness and its handler.
    assert.equal((h.find('.is-stored button') as HTMLButtonElement).disabled, true);
    const chosen: string[] = [];
    props.aiBusy = false;
    props.onChooseChoice = label => { chosen.push(label); };
    await h.rerender();
    assert.equal((h.find('.is-stored button') as HTMLButtonElement).disabled, false);
    await h.click('.is-stored button');
    assert.deepEqual(chosen, ["First"]);
  } finally { h.unmount(); await loaded.close(); }
});

test("SolvePage accessories keep identity until a real dependency changes", async () => {
  type MessagesProps = React.ComponentProps<typeof import("../src/solve/conversationParts.tsx").ChatMessages>;
  let accessory: MessagesProps["assistantMessageAccessory"];
  const loaded = await loadRuntimeHook<typeof SolvePage>("src/solve/SolvePage.tsx", {
    "src/solve/conversationParts.tsx": { ChatMessages: (props: MessagesProps) => { accessory = props.assistantMessageAccessory; return null; } },
  });
  const props = propsFor([{ id: "a0", role: "assistant", displayText: "Streaming" }]);
  const h = await mount(() => React.createElement(loaded.hook, props));
  try {
    const initial = accessory;
    await h.rerender();
    assert.equal(accessory, initial);
    const changes: Array<() => void> = [
      () => { props.aiBusy = false; },
      () => { props.MathText = () => null; },
      () => { props.onSelectHomeworkIssue = () => {}; },
      () => { props.onHomeworkFeedback = () => {}; },
      () => { props.homeworkStalledIds = ["a0"]; },
      () => { props.onHomeworkRetry = () => {}; },
      () => { props.onChooseChoice = () => {}; },
      () => { props.conversation = [...props.conversation, { id: "a1", role: "assistant", displayText: "New reply" }]; },
      () => { props.reviewChat = {
        view: { active: false, paused: false, position: 1, total: 0, currentMessageId: "", busy: false, error: "", dueCount: 0 },
        start: async () => false, stop: async () => false, grade: async () => false, retry: async () => false,
        isCurrent: () => false, requestContext: () => ({}), cardBack: () => "", stuckPoint: () => "",
      }; },
    ];
    for (const change of changes) {
      const previous = accessory;
      change();
      await h.rerender();
      assert.notEqual(accessory, previous, change.toString());
      await h.rerender();
      const stable = accessory;
      await h.rerender();
      assert.equal(accessory, stable);
    }
  } finally { h.unmount(); await loaded.close(); }
});

test("ChatPage material accessory keeps identity and reads updated notebook and source dependencies", async () => {
  type Chat = typeof import("../src/chat/ChatPage.tsx").default;
  type MessagesProps = React.ComponentProps<typeof import("../src/solve/conversationParts.tsx").ChatMessages>;
  let accessory: MessagesProps["studentMessageAccessory"];
  const loaded = await loadRuntimeHook<Chat>("src/chat/ChatPage.tsx", {
    "src/solve/conversationParts.tsx": { ChatMessages: (props: MessagesProps) => { accessory = props.studentMessageAccessory; return null; } },
  });
  const noop = () => {};
  const props: React.ComponentProps<Chat> = {
    thread: { conversation: [{ role: "user", id: "u0", displayText: "Question", imageDataUrls: ["image-a"] }],
      images: [], input: "", retry: noop, reset: noop, setInput: noop, send: noop, stop: noop },
    entitlement: {}, maxImagesThisTurn: 4, onSelectImages: noop, handleTabChange: noop,
    MathText: () => null, VoiceInputButton: () => null, UsageBlockedNotice: () => null,
    notebookStudy: { name: "Book", selection: { notebookId: "book-a", studyMode: "ask" }, writable: true, missing: false,
      defaultSubjectKey: "math", onOpenNotebook: noop, onSelectMode: noop, onOpenReview: noop, onSavePractice: async () => null },
  };
  const message = { id: "u0", role: "user" as const, text: "Question", imageUrls: ["image-a"] };
  const material = () => accessory!(message) as React.ReactElement<{ notebookId: string; message: { imageDataUrls: string[] } }>;
  const h = await mount(() => React.createElement(loaded.hook, props));
  try {
    const first = accessory;
    await h.rerender();
    assert.equal(accessory, first);
    assert.equal(material().props.notebookId, "book-a");
    props.notebookStudy = { ...props.notebookStudy!, selection: { notebookId: "book-b", studyMode: "ask" } };
    await h.rerender();
    assert.notEqual(accessory, first);
    assert.equal(material().props.notebookId, "book-b");
    const previous = accessory;
    props.thread = { ...props.thread, conversation: [{ ...props.thread.conversation[0], imageDataUrls: ["image-b"] }] };
    await h.rerender();
    assert.notEqual(accessory, previous);
    assert.deepEqual(material().props.message.imageDataUrls, ["image-b"]);
    props.notebookStudy = { ...props.notebookStudy, writable: false };
    await h.rerender();
    assert.equal(accessory, undefined);
  } finally { h.unmount(); await loaded.close(); }
});
