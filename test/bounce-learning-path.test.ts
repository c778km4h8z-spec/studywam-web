import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { window } from "./support-dom.ts";
import type { ChatMessages as ChatMessagesType } from "../src/solve/conversationParts.tsx";
import type SolvePageType from "../src/solve/SolvePage.tsx";
import type ExplainPageType from "../src/explain/ExplainPage.tsx";
import type BrandLoadingStateType from "../src/app/BrandLoadingState.tsx";
import { statusPhrasesFor } from "../src/ui/statusPhrases.ts";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)), configFile: false,
  plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] },
});
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx") as { ChatMessages: typeof ChatMessagesType };
const { default: SolvePage } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx") as { default: typeof SolvePageType };
const { default: ExplainPage } = await vite.ssrLoadModule("/src/explain/ExplainPage.tsx") as { default: typeof ExplainPageType };
const { default: BrandLoadingState } = await vite.ssrLoadModule("/src/app/BrandLoadingState.tsx") as { default: typeof BrandLoadingStateType };
test.after(() => vite.close());

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
});
test.after(() => {
  if (originalMatchMedia) Object.defineProperty(window, "matchMedia", originalMatchMedia);
  else Reflect.deleteProperty(window, "matchMedia");
});

const noop = () => {};
const MathText = ({ text }: { text: string }) => React.createElement("span", { "data-readable": true }, text);
const question = { id: "msg-1790000000000-question", role: "user", displayText: "Find the vertex" };
const prompt = { id: "msg-1790000000000-prompt", role: "assistant", displayText: "What could you complete?" };
const student = { id: "msg-1790000000000-student", role: "user", displayText: "I would add four" };
const reply = { id: "msg-1790000000000-reply", role: "assistant", displayText: "" };
const unclosedDiagram = '<diagram>{"schemaVersion":1,"type":"plot"';

function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
  // The components use both browser and global timers; advance one clock for both.
  t.mock.method(window, "setTimeout", (handler: TimerHandler, delay = 0) =>
    setTimeout(() => { if (typeof handler === "function") handler(); }, delay) as unknown as number);
  t.mock.method(window, "clearTimeout", (id: number) => clearTimeout(id));
}

function view<P extends object>(t: TestContext, Component: React.ComponentType<P>, initial: P,
  selector = ".msc-line-item-pending .msc-bounce") {
  clock(t);
  let props = initial;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = () => act(() => root.render(React.createElement(Component, props)));
  t.after(() => { act(() => root.unmount()); container.remove(); });
  render();
  return {
    container,
    motion: () => container.querySelector(selector)?.getAttribute("data-motion") ?? null,
    status: () => container.querySelector(selector)?.parentElement?.querySelector(".msc-status-phrase")?.textContent,
    set(next: Partial<P>) { props = { ...props, ...next }; render(); },
    tick(ms: number) { act(() => t.mock.timers.tick(ms)); },
    click(selector: string) {
      const button = container.querySelector(selector);
      assert.ok(button, `expected ${selector}`);
      act(() => button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true })));
    },
  };
}

function chatProps(overrides: Partial<React.ComponentProps<typeof ChatMessages>> = {}): React.ComponentProps<typeof ChatMessages> {
  return { conversation: [question], aiBusy: true, solveThinkingPhase: "reasoning", sessionId: "bounce-learning",
    thinkingStartedAt: null, MathText, ...overrides };
}

function explainProps(): React.ComponentProps<typeof ExplainPage> {
  return {
    SUBJECTS: { math: { label: "Mathematics" } }, subject: "math", entitlement: {}, handleTabChange: noop,
    explainProblem: "Find the vertex", setExplainProblem: noop, explainBusy: true, explainThinkingPhase: "reading",
    explainImages: [], maxImagesThisTurn: 4, handleExplainImageSelect: noop, setExplainImages: noop,
    explainText: "I completed the square", setExplainText: noop, handleCheckExplain: noop, explainFeedback: "",
    onToggleExplainSessionCompleted: noop, explainFollowUpInput: "", setExplainFollowUpInput: noop,
    handleExplainFollowUp: noop, onStopExplain: noop, UsageBlockedNotice: () => null, VoiceInputButton: () => null, MathText,
  };
}

function solveProps(): React.ComponentProps<typeof SolvePage> {
  return {
    SUBJECTS: { math: { label: "Mathematics" } }, solveSubject: "math", conversation: [],
    onToggleSessionCompleted: noop, entitlement: {}, handleTabChange: noop,
    problemImages: [], maxImagesThisTurn: 4, handleImageSelect: noop, setProblemImages: noop,
    problemText: "Find the mistakes", setProblemText: noop, aiBusy: false, runTurn: noop, onStopGenerating: noop,
    chatImages: [], handleChatImageSelect: noop, setChatImages: noop, chatInput: "", setChatInput: noop,
    onFinishRedoReview: async () => ({ ok: true }), onLastStoppedAction: noop, resetSolve: noop,
    hasFeature: () => true, setLocalStorageError: noop, setLastSavedEntryId: noop, setSavingEntry: noop,
    addEntry: async () => null, UNCLASSIFIED_TOPIC: "unclassified", UNFILLED_REASON: "unfilled", setSavedMsg: noop,
    entries: [], LocalStudyStorageError: Error, UsageBlockedNotice: () => null, MathText, VoiceInputButton: () => null,
    greeting: "Ready", onSelectHomeworkIssue: noop, onSelectPendingQuestion: noop,
    questionDoneIds: [], onBackToQuestionList: noop,
    onViewFullRedoConversation: noop,
  };
}

test("a student follow-up keeps thinking until the server sends a live status line; then it swaps and shows that line", t => {
  const screen = view(t, ChatMessages, chatProps());
  assert.equal(screen.motion(), "think");
  screen.tick(1600);
  screen.set({ conversation: [question, prompt, student, reply] });
  assert.equal(screen.motion(), "think", "no guessing from the shape of the conversation");
  assert.ok(statusPhrasesFor("solve", "reasoning").includes(screen.status() || ""), "a short word, not a claim about checking");
  screen.set({ liveStatusText: "Looking at your first step" });
  assert.equal(screen.motion(), "swap");
  assert.equal(screen.status(), "Looking at your first step");
  assert.equal((screen.status() || "").includes("老师"), false, "the wait does not repeat the teacher's name");
  assert.ok(screen.container.textContent?.includes(student.displayText));
});

test("an empty conversation shows three pending dots immediately and removes them when waiting ends without an answer", t => {
  const screen = view(t, ChatMessages, chatProps({ conversation: [], solveThinkingPhase: "preparing" }));
  assert.equal(screen.motion(), "open");
  assert.equal(screen.container.querySelectorAll(".msc-line-item-pending .msc-bounce-ball > i").length, 3);
  assert.ok(screen.container.querySelector('.msc-line-item-pending [role="status"]'));
  assert.ok(screen.status(), "the empty transcript must still explain that the request is waiting");
  screen.set({ aiBusy: false });
  assert.equal(screen.motion(), null);
  assert.equal(screen.container.querySelector(".msc-line-item-pending"), null);
  screen.tick(2_000);
  assert.equal(screen.container.querySelector(".msc-bounce"), null, "ending without an answer must leave no ghost or gather");
});

test("a chat follow-up keeps thinking instead of comparing a student's working", t => {
  const screen = view(t, ChatMessages, chatProps({
    conversation: [question, prompt, student, reply], statusPool: "chat", transcriptMode: "chat",
  }));
  assert.equal(screen.motion(), "think");
  assert.ok(statusPhrasesFor("chat", "reasoning").includes(screen.status() || ""));
});

test("adding the stream placeholder preserves the original 1600ms hold", t => {
  const screen = view(t, ChatMessages, chatProps({ solveThinkingPhase: "reading" }));
  assert.equal(screen.motion(), "read");
  screen.tick(100);
  screen.set({ conversation: [question, reply], solveThinkingPhase: "reasoning" });
  screen.tick(1499);
  assert.equal(screen.motion(), "read");
  screen.tick(1);
  assert.equal(screen.motion(), "think", "the placeholder must not remount and restart the hold");
});

test("an unclosed-only solve diagram draws without gathering or exposing its JSON", t => {
  const screen = view(t, ChatMessages, chatProps());
  screen.tick(100);
  screen.set({ conversation: [question, { ...reply, displayText: unclosedDiagram }], solveThinkingPhase: "composing" });
  assert.equal(screen.motion(), "think");
  screen.tick(1499);
  assert.equal(screen.motion(), "think");
  screen.tick(1);
  assert.equal(screen.motion(), "draw");
  assert.ok(statusPhrasesFor("solve", "drawing").includes(screen.status() || ""));
  assert.ok(screen.container.querySelector(".msc-diagram-pending"));
  assert.equal(screen.container.textContent?.includes("schemaVersion"), false);
  screen.tick(5_000);
  assert.equal(screen.motion(), "draw", "diagram markup is not a visible answer");
});

test("the first visible solve answer gathers for exactly 600ms and stays terminal through finalizing", t => {
  const screen = view(t, ChatMessages, chatProps());
  screen.tick(100);
  const answered = { ...reply, displayText: "Compare the two sides" };
  screen.set({ conversation: [question, answered], solveThinkingPhase: "composing" });
  assert.equal(screen.motion(), "gather", "visible text bypasses the minimum hold while aiBusy remains true");
  // #378 起 aria-hidden / inert 挂在外层 li.msc-line-item 上
  assert.equal(screen.container.querySelector(".msc-line-item-pending")?.closest("li")?.getAttribute("aria-hidden"), "true");
  assert.ok(screen.container.textContent?.includes(answered.displayText));
  screen.tick(100);
  screen.set({ solveThinkingPhase: "finalizing" });
  screen.tick(100);
  screen.set({ solveThinkingPhase: "reasoning" });
  screen.tick(399);
  assert.equal(screen.motion(), "gather");
  screen.tick(1);
  assert.equal(screen.motion(), null);
  screen.set({ solveThinkingPhase: "composing" });
  screen.tick(2_000);
  assert.equal(screen.motion(), null, "late phases cannot restart waiting in the same request");
  screen.set({ aiBusy: false, solveThinkingPhase: "finalizing" });
  screen.set({ aiBusy: true, conversation: [question, answered, student], solveThinkingPhase: "reasoning" });
  assert.equal(screen.motion(), "think", "a later actual request must start a fresh wait");
});

test("cancellation hides gather immediately and its old timer cannot hide a new solve request", t => {
  const screen = view(t, ChatMessages, chatProps());
  screen.tick(100);
  const partial = { ...reply, displayText: "A partial answer" };
  screen.set({ conversation: [question, partial], solveThinkingPhase: "composing" });
  assert.equal(screen.motion(), "gather");
  screen.tick(100);
  screen.set({ aiBusy: false, apiError: "Stopped", conversation: [question, { ...partial, generationStatus: "incomplete" }] });
  assert.equal(screen.motion(), null);
  screen.set({ aiBusy: true, apiError: "", conversation: [question], solveThinkingPhase: "reading" });
  assert.equal(screen.motion(), "read");
  screen.tick(600);
  assert.equal(screen.motion(), "read", "the cancelled gather deadline must not affect the new request");
  screen.set({ aiBusy: false, apiError: "Cancelled before an answer" });
  assert.equal(screen.motion(), null);
  screen.tick(5_000);
  assert.equal(screen.motion(), null);
});

test("initial explain uses read and think, keeps diagram-only output drawing, then gathers on visible feedback", t => {
  const screen = view(t, ExplainPage, explainProps(), ".msc-thinking-status .msc-bounce");
  assert.equal(screen.motion(), "read");
  screen.tick(1600);
  screen.set({ explainThinkingPhase: "reasoning" });
  assert.equal(screen.motion(), "think");
  assert.ok(statusPhrasesFor("explain", "reasoning").includes(screen.status() || ""));
  assert.equal((screen.status() || "").includes("老师"), false, "the wait does not repeat the teacher's name");
  screen.tick(1600);
  screen.set({ explainThinkingPhase: "composing", explainCheckPreview: { text: unclosedDiagram, incomplete: false } });
  assert.equal(screen.motion(), "draw", "an unclosed-only initial preview must not count as an answer");
  assert.ok(statusPhrasesFor("explain", "drawing").includes(screen.status() || ""));
  screen.tick(100);
  screen.set({ explainCheckPreview: { text: "The equality changed", incomplete: false } });
  assert.equal(screen.motion(), "gather");
  screen.tick(100);
  screen.set({ explainThinkingPhase: "finalizing" });
  screen.tick(499);
  assert.equal(screen.motion(), "gather");
  screen.tick(1);
  assert.equal(screen.motion(), null);
  screen.set({ explainThinkingPhase: "reasoning" });
  assert.equal(screen.motion(), null);
});

test("completed initial explain feedback gathers even when no preview text was rendered", t => {
  const screen = view(t, ExplainPage, explainProps(), ".msc-thinking-status .msc-bounce");
  assert.equal(screen.motion(), "read");
  screen.tick(100);
  screen.set({
    explainBusy: false, explainThinkingPhase: "finalizing", explainCheckPreview: null,
    explainFeedback: JSON.stringify({ verdict: "The equality changed", correct: [], missed: [], next: "Check both sides" }),
    explainMessages: [],
  });
  assert.equal(screen.motion(), "gather", "completed feedback is a real answer even if composing was batched away");
  assert.ok(screen.container.textContent?.includes("The equality changed"));
  screen.tick(599);
  assert.equal(screen.motion(), "gather");
  screen.tick(1);
  assert.equal(screen.motion(), null);
});

test("a complete explain follow-up gathers when its visible answer arrives directly in finalizing", t => {
  const screen = view(t, ExplainPage, {
    ...explainProps(), explainBusy: false, explainThinkingPhase: "finalizing", explainFeedback: "Earlier feedback",
  }, ".msc-thinking-status .msc-bounce");
  assert.equal(screen.motion(), null, "historical feedback must not replay gather on mount");
  const followUp = { id: student.id, role: "user" as const, apiContent: student.displayText, displayText: student.displayText };
  screen.set({ explainBusy: true, explainThinkingPhase: "reasoning", explainMessages: [followUp] });
  assert.equal(screen.motion(), "think");
  screen.tick(100);
  const answer = { id: reply.id, role: "assistant" as const, apiContent: "Compare both sides", displayText: "Compare both sides" };
  screen.set({ explainThinkingPhase: "finalizing", explainMessages: [followUp, answer] });
  assert.equal(screen.motion(), "gather");
  screen.tick(600);
  assert.equal(screen.motion(), null);
  screen.set({ explainBusy: false });
  assert.equal(screen.motion(), null);
});

test("an explain revision follows its preview and completion instead of a stopped older follow-up", t => {
  const screen = view(t, ExplainPage, {
    ...explainProps(), explainFeedback: "Earlier feedback", explainCheckPreview: { text: "", incomplete: false },
    explainMessages: [
      { id: student.id, role: "user", apiContent: student.displayText, displayText: student.displayText },
      { id: reply.id, role: "assistant", apiContent: "Older partial", displayText: "Older partial", generationStatus: "incomplete" },
    ],
  }, ".msc-thinking-status .msc-bounce");
  assert.equal(screen.motion(), "read", "the earlier follow-up's incomplete flag cannot cancel this check");
  screen.tick(1600);
  screen.set({ explainThinkingPhase: "composing", explainCheckPreview: { text: unclosedDiagram, incomplete: false } });
  assert.equal(screen.motion(), "draw");
  screen.tick(100);
  screen.set({
    explainBusy: false, explainThinkingPhase: "finalizing", explainCheckPreview: null,
    explainFeedback: JSON.stringify({ verdict: "The revised equality holds", correct: [], missed: [], next: "Continue" }),
  });
  assert.equal(screen.motion(), "gather", "completed revision feedback must not use stale follow-up cancellation");
  screen.tick(599);
  assert.equal(screen.motion(), "gather");
  screen.tick(1);
  assert.equal(screen.motion(), null);
});

// F20 H2: the home box has no "find mistakes" mode any more, so a stray batch-check job never draws a waiting screen there.
test("the home screen no longer shows a batch-check waiting state or a mode switch", t => {
  const screen = view(t, SolvePage, { ...solveProps(), batchCheckBusy: true, batchCheckThinkingPhase: "reading" } as React.ComponentProps<typeof SolvePage>, ".msc-batch-check-pending .msc-bounce");
  assert.equal(screen.motion(), null);
  assert.equal(screen.container.querySelector(".msc-batch-check-pending"), null);
  assert.equal(screen.container.querySelector(".msc-mode-switch"), null);
  assert.equal(screen.container.querySelectorAll("textarea.msc-home-composer-input").length, 1);
});

test("the boot screen retains its reveal delay and maps preparing to open and loading to orbit", t => {
  const screen = view(t, BrandLoadingState, { message: "Loading", phase: "preparing" }, ".brand-loading-content .msc-bounce");
  assert.equal(screen.motion(), null);
  screen.tick(399);
  assert.equal(screen.motion(), null);
  screen.tick(1);
  assert.equal(screen.motion(), "open");
  screen.set({ phase: "loading" });
  screen.tick(1199);
  assert.equal(screen.motion(), "open");
  screen.tick(1);
  assert.equal(screen.motion(), "orbit");
});
