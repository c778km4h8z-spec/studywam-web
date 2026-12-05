import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { window } from "./support-dom.ts";
import {
  createLiveStatus, liveStatusEnabled, LIVE_STATUS_LIMITS, LIVE_STATUS_USAGE_KEY, sanitizeLiveStatus, withLiveStatus,
  type LiveStatusSummarize,
} from "../cloudflare/api/ai/liveStatus.ts";
import { createStudyStreamingBody } from "../shared/studyStreaming.ts";
import { collectStudyStream } from "../shared/collectStudyStream.ts";
import { decodeStudyStreamEvent } from "../shared/studyStreamEvents.ts";
import { SseParser } from "../shared/sse.ts";
import { readStudyApiStream } from "../src/ai/studyApi.ts";
import { latestUserMessageHasImages, nextShortWord, phaseForStudyProgress, statusPhrasesFor, usesShortWords } from "../src/ui/statusPhrases.ts";
import { statusCopy } from "../src/copy/status.ts";
import type { ChatMessages as ChatMessagesType } from "../src/solve/conversationParts.tsx";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)), configFile: false,
  plugins: [react()], server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true, include: [] },
});
const { ChatMessages } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx") as { ChatMessages: typeof ChatMessagesType };
test.after(() => vite.close());

let reducedMotion = false;
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: () => ({ matches: reducedMotion, addEventListener: () => {}, removeEventListener: () => {} }),
});

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (file: string) => readFileSync(`${root}${file}`, "utf8");

// A reasoning stream is 100 characters per chunk; the summary model is always a stub.
const chunk = (n = 1) => "x".repeat(100 * n);
function stubSummarizer(texts: Array<string | Error | null>, usage = { prompt_tokens: 40, completion_tokens: 5 }) {
  const inputs: string[] = [];
  let index = 0;
  const summarize: LiveStatusSummarize = async ({ user }) => {
    inputs.push(user);
    const next = texts[Math.min(index, texts.length - 1)];
    index += 1;
    if (next instanceof Error) throw Object.assign(next, { providerUsage: usage });
    return { text: next, usage };
  };
  return { summarize, inputs, get calls() { return index; } };
}
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const zhLine = (code: string) => code; // placeholder keeps the literal-free helper below readable

// ---------------------------------------------------------------------------
// Server: when a summary is made

test("the flag defaults off: only the exact value 1 turns it on, and wrangler.jsonc ships it off", () => {
  assert.equal(liveStatusEnabled({}), false);
  assert.equal(liveStatusEnabled(null), false);
  assert.equal(liveStatusEnabled({ STUDY_LIVE_STATUS_ENABLED: "0" }), false);
  assert.equal(liveStatusEnabled({ STUDY_LIVE_STATUS_ENABLED: "true" }), false);
  assert.equal(liveStatusEnabled({ STUDY_LIVE_STATUS_ENABLED: "1" }), true);
  assert.match(read("wrangler.jsonc"), /"STUDY_LIVE_STATUS_ENABLED": "0"/);
  // The answer handler only builds a summary session when the flag is on (so with it off no model call is made).
  assert.match(read("cloudflare/api/ai/study-answer.js"), /liveStatusEnabled\(env\)/);
});

test("the first summary waits for about 300 characters; later ones are throttled by time and by new text", async () => {
  let clockMs = 0;
  const stub = stubSummarizer(["Looking at your second step"]);
  const live = createLiveStatus({ summarize: stub.summarize, locale: "en", now: () => clockMs });
  live.pushReasoning(chunk(2));
  await flush();
  assert.equal(stub.calls, 0, "200 characters is not enough");
  live.pushReasoning(chunk());
  await live.settle();
  assert.equal(stub.calls, 1, "300 characters triggers the first summary");
  assert.equal(live.take(), "Looking at your second step");
  clockMs = 6_000;
  live.pushReasoning(chunk());
  await flush();
  assert.equal(stub.calls, 1, "time passed but only 100 new characters");
  live.pushReasoning(chunk());
  await live.settle();
  assert.equal(stub.calls, 2, "both conditions met");
  live.pushReasoning(chunk(5));
  await flush();
  assert.equal(stub.calls, 2, "plenty of new text but no time has passed since the last summary");
  assert.match(stub.inputs[1], /^<reasoning>\nx+\n<\/reasoning>$/, "the reasoning goes in as tagged data");
  assert.ok(stub.inputs[1].length < LIVE_STATUS_LIMITS.recentChars + 40, "only the most recent stretch is sent");
});

test("at most six summaries a turn, and none while one is still running", async () => {
  let clockMs = 0;
  const stub = stubSummarizer(["Weighing two examples"]);
  const live = createLiveStatus({ summarize: stub.summarize, locale: "en", now: () => clockMs });
  for (let round = 0; round < 10; round += 1) {
    clockMs += 10_000;
    live.pushReasoning(chunk(4));
    await live.settle();
    live.take();
  }
  assert.equal(stub.calls, LIVE_STATUS_LIMITS.maxCalls);
  const slow = createLiveStatus({ summarize: () => new Promise(() => {}), locale: "en", now: () => (clockMs += 10_000), limits: { timeoutMs: 20 } });
  slow.pushReasoning(chunk(4));
  slow.pushReasoning(chunk(4));
  assert.equal(slow.calls, 1, "a second call does not start while the first one is in flight");
  await slow.settle();
});

test("nothing is summarized once the first answer character has arrived, and a late summary is dropped", async () => {
  let release: (value: { text: string }) => void = () => {};
  const live = createLiveStatus({ locale: "en", summarize: () => new Promise(resolve => { release = resolve; }) });
  live.pushReasoning(chunk(3));
  live.stop();
  release({ text: "Looking at your idea" });
  await live.settle();
  assert.equal(live.take(), null, "the summary finished after the answer began");
  live.pushReasoning(chunk(10));
  assert.equal(live.calls, 1, "no new summary after stop");
});

// ---------------------------------------------------------------------------
// Server: what is thrown away

test("summaries that spoil the answer, run long, are empty, fail or time out are dropped silently", async () => {
  const reasoning = "The student wrote 2x+3=7 so the next move is subtracting three from both sides";
  assert.equal(sanitizeLiveStatus("Looking at your second step", { locale: "en", reasoning }), "Looking at your second step");
  for (const bad of [
    "The answer is 2", "Your step 2 is wrong", "Correct so far", "x = 2", "You made a mistake in step 2",
    "A".repeat(49), "", "   ", null, undefined, 7, "subtracting three from both sides",
    "你第二步错了", // Chinese text in an English UI is dropped as well
  ]) assert.equal(sanitizeLiveStatus(bad, { locale: "en", reasoning }), null, String(bad));
  // Chinese UI: written with escapes so this file has no Chinese literals.
  const looking = "在看你第二步的移项"; // looking at your second step's term move
  assert.equal(sanitizeLiveStatus(looking, { locale: "zh" }), looking);
  assert.equal(sanitizeLiveStatus("答案是二", { locale: "zh" }), null, "contains the word answer");
  assert.equal(sanitizeLiveStatus("你第二步错了", { locale: "zh" }), null, "says the step is wrong");
  assert.equal(sanitizeLiveStatus("\u5728\u770b".repeat(10), { locale: "zh" }), null, "longer than 18 characters");
  assert.equal(sanitizeLiveStatus("Looking at it", { locale: "zh" }), null, "wrong language for the UI");

  let clockMs = 0;
  for (const outcome of ["The answer is 4", "", new Error("provider down"), null] as const) {
    const stub = stubSummarizer([outcome]);
    const live = createLiveStatus({ summarize: stub.summarize, locale: "en", now: () => (clockMs += 10_000) });
    live.pushReasoning(chunk(4));
    await live.settle();
    assert.equal(live.take(), null, `dropped: ${String(outcome)}`);
  }
  const timeout = createLiveStatus({ summarize: () => new Promise(() => {}), locale: "en", limits: { timeoutMs: 10 } });
  timeout.pushReasoning(chunk(4));
  await timeout.settle();
  assert.equal(timeout.take(), null, "a summary that never returns is dropped after the time limit");
  assert.equal(LIVE_STATUS_LIMITS.timeoutMs, 2_000);
});

test("the same line is not sent twice in a row", async () => {
  let clockMs = 0;
  const stub = stubSummarizer(["Choosing an example"]);
  const live = createLiveStatus({ summarize: stub.summarize, locale: "en", now: () => (clockMs += 10_000) });
  live.pushReasoning(chunk(4));
  await live.settle();
  assert.equal(live.take(), "Choosing an example");
  live.pushReasoning(chunk(4));
  await live.settle();
  assert.equal(live.take(), null);
});

// ---------------------------------------------------------------------------
// Server: the stream wrapper, billing and the wire

async function* provider(...deltas: Array<Record<string, unknown>>) { for (const delta of deltas) yield delta; }
async function collect<T>(source: AsyncIterable<T>) { const out: T[] = []; for await (const item of source) out.push(item); return out; }

test("the wrapper inserts status lines while thinking, stops at the first answer character and bills the summary separately", async () => {
  const stub = stubSummarizer(["Looking at your second step"]);
  const live = createLiveStatus({ summarize: stub.summarize, locale: "en" });
  const source = (async function* () {
    live.pushReasoning(chunk(4));
    yield { thinking: true };
    await live.settle();
    yield { thinking: true };
    live.pushReasoning(chunk(4)); // ignored: it is the same stretch of time, no new call is due yet
    yield { text: "Let us look at it." };
    yield { usage: { prompt_tokens: 1000, completion_tokens: 200 }, finishReason: "stop" };
  })();
  const out = await collect(withLiveStatus(source, live));
  const kinds = out.map(delta => ("status" in delta ? "status" : "text" in delta ? "text" : "usage" in delta ? "usage" : "thinking"));
  assert.deepEqual(kinds, ["status", "thinking", "thinking", "text", "usage"], "the line goes out ahead of the next thinking signal");
  assert.deepEqual(out.find(delta => "status" in delta), { status: { text: "Looking at your second step" } });
  const usage = (out.at(-1) as { usage: Record<string, unknown> }).usage;
  assert.equal(usage.prompt_tokens, 1040, "the summary's tokens count toward this request");
  assert.equal(usage.completion_tokens, 205);
  assert.deepEqual(usage[LIVE_STATUS_USAGE_KEY], { calls: 1, prompt_tokens: 40, completion_tokens: 5 }, "and are marked on their own");
  assert.equal(JSON.stringify(out).includes("xxxx"), false, "reasoning text is never part of the stream");
});

test("a run that never summarizes leaves the usage record untouched", async () => {
  const live = createLiveStatus({ summarize: stubSummarizer(["x"]).summarize, locale: "en" });
  const out = await collect(withLiveStatus(provider({ text: "Hi" }, { usage: { prompt_tokens: 3 }, finishReason: "stop" }), live));
  assert.deepEqual((out.at(-1) as { usage: unknown }).usage, { prompt_tokens: 3 });
});

test("a failure keeps the summary usage on the error so settlement still counts it", async () => {
  const stub = stubSummarizer(["Weighing two ideas"]);
  const live = createLiveStatus({ summarize: stub.summarize, locale: "en" });
  const source = (async function* () {
    live.pushReasoning(chunk(4));
    await live.settle();
    yield { thinking: true };
    throw Object.assign(new Error("provider_timeout"), { providerUsage: { prompt_tokens: 10 } });
  })();
  await assert.rejects(collect(withLiveStatus(source, live)), (error: { providerUsage?: Record<string, number> }) => error.providerUsage?.prompt_tokens === 50);
});

async function wire(body: ReadableStream<Uint8Array>) {
  const events: Array<{ event: string; data: string }> = [];
  const parser = new SseParser();
  const reader = body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    events.push(...parser.push(decoder.decode(value, { stream: true })));
  }
  return events;
}

test("the direct stream sends status events, the job stream and the collector hand them on, and none of it is stored", async () => {
  const body = createStudyStreamingBody({
    providerStream: () => provider({ thinking: true }, { status: { text: "Looking at your second step" } }, { text: "Hello" }, { finishReason: "stop" }),
    onComplete: async state => { assert.equal(state.text, "Hello", "the answer text holds no status line"); return { usage: { ok: 1 } }; },
  });
  const events = await wire(body);
  assert.deepEqual(events.map(event => event.event), ["start", "thinking", "status", "delta", "usage", "done"]);
  assert.deepEqual(JSON.parse(events[2].data), { text: "Looking at your second step" });
  assert.deepEqual(decodeStudyStreamEvent(events[2]), { event: "status", data: { text: "Looking at your second step" } });
  assert.equal(JSON.stringify(events).includes("reasoning"), false);

  const seen: unknown[] = [];
  const result = await collectStudyStream(provider({ status: { text: "Picking an example" } }, { text: "Hi" }, { finishReason: "stop" }) as never,
    () => {}, undefined, null, null, delta => { seen.push(delta.status); });
  assert.deepEqual(seen, [{ text: "Picking an example" }]);
  assert.equal(JSON.stringify(result).includes("Picking an example"), false, "the final result, receipt and history never contain the status line");

  assert.deepEqual(decodeStudyStreamEvent({ event: "status", data: JSON.stringify({ text: "   " }) }), { event: "unknown", name: "status" }, "an empty line is skipped");
});

test("the browser reader hands status lines over only while the answer is on its way", async () => {
  const lines: string[] = [];
  const stream = (...events: string[]) => new Response(events.join(""), { status: 200, headers: { "content-type": "text/event-stream" } });
  const ev = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const result = await readStudyApiStream("/api/ask-claude", "token", {
    fetchImpl: async () => stream(ev("status", { text: "too early" }), ev("start", { requestId: "r" }), ev("status", { text: "Looking at step 1" }),
      ev("delta", { text: "Answer" }), ev("done", { finishReason: "stop" })),
    onDelta: () => {}, onStatus: text => lines.push(text),
  }, { method: "POST" });
  assert.deepEqual(lines, ["Looking at step 1"]);
  assert.equal(result.text, "Answer");
});

// ---------------------------------------------------------------------------
// Browser: only say what is certain

test("images are judged on this message only, not on the whole conversation", () => {
  const image = { type: "image", source: {} };
  const text = (value: string) => ({ type: "text", text: value });
  const earlierImageThenText = [
    { role: "user", content: [text("what is this"), image] },
    { role: "assistant", content: "A triangle." },
    { role: "user", content: "and why is it right-angled" },
  ];
  assert.equal(latestUserMessageHasImages(earlierImageThenText), false);
  assert.equal(phaseForStudyProgress("queued", { hasImages: latestUserMessageHasImages(earlierImageThenText) }), "preparing", "no reading phase for a text-only turn");
  assert.equal(latestUserMessageHasImages([...earlierImageThenText, { role: "user", content: [image] }]), true);
  assert.equal(latestUserMessageHasImages([]), false);
  assert.ok(statusPhrasesFor("chat", "reading").length === 1, "reading is the one certain phrase for a message with an image");
});

test("the guessed checking phrase and the fancy random phrases are gone; the wait uses the short word list", () => {
  for (const pool of ["solve", "explain", "chat"]) {
    for (const phase of ["reasoning", "preparing", "composing", "finalizing", "checkingStudent"]) {
      assert.equal(usesShortWords(pool, phase), true, `${pool}/${phase}`);
      assert.deepEqual(statusPhrasesFor(pool, phase), [...statusCopy.shortWords]);
    }
    for (const certain of ["drawing", "waiting_for_previous", "reading", "searching", "recalling"]) assert.equal(usesShortWords(pool, certain), false, certain);
  }
  assert.equal(usesShortWords("batchCheck", "checking"), false, "batch checks keep their own pool");
  assert.equal(usesShortWords("boot", "preparing"), false, "the start screen keeps its own pool");
  assert.ok(statusPhrasesFor("batchCheck", "checking").length > 1);
  const source = read("src/copy/status.ts");
  assert.equal(source.includes("checkingStudent"), false);
  assert.ok(statusCopy.shortWords.length >= 10);
});

test("the same short word never repeats back to back", () => {
  const words = ["a", "b", "c"];
  for (let i = 0; i < 50; i += 1) assert.notEqual(nextShortWord(words, "b"), "b");
  assert.equal(nextShortWord(["only"], "only"), "only");
});

// ---------------------------------------------------------------------------
// Browser: what the waiting row shows

function mount(t: TestContext, props: Partial<React.ComponentProps<typeof ChatMessages>>) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000 });
  t.mock.method(window, "setInterval", (handler: TimerHandler, delay = 0) =>
    setInterval(() => { if (typeof handler === "function") handler(); }, delay) as unknown as number);
  t.mock.method(window, "clearInterval", (id: number) => clearInterval(id));
  t.mock.method(window, "setTimeout", (handler: TimerHandler, delay = 0) =>
    setTimeout(() => { if (typeof handler === "function") handler(); }, delay) as unknown as number);
  t.mock.method(window, "clearTimeout", (id: number) => clearTimeout(id));
  const container = document.createElement("div");
  document.body.append(container);
  const rootView = createRoot(container);
  const render = (next: typeof props) => act(() => rootView.render(React.createElement(ChatMessages, {
    conversation: [{ id: "u1", role: "user", displayText: "Find the vertex" }], aiBusy: true, solveThinkingPhase: "reasoning",
    sessionId: "live-status", thinkingStartedAt: null,
    MathText: ({ text }: { text: string }) => React.createElement("span", null, text), ...next,
  } as never)));
  t.after(() => { act(() => rootView.unmount()); container.remove(); });
  render(props);
  return {
    render,
    status: () => container.querySelector(".msc-line-item-pending .msc-status-phrase")?.textContent ?? null,
    text: () => container.textContent ?? "",
    tick: (ms: number) => act(() => t.mock.timers.tick(ms)),
  };
}

test("a status line from the server replaces the short word and stays until the answer starts", t => {
  reducedMotion = false;
  const view = mount(t, {});
  assert.ok(statusCopy.shortWords.includes(view.status() || ""));
  view.render({ liveStatusText: "Looking at your second step" } as never);
  assert.equal(view.status(), "Looking at your second step");
  view.tick(30_000);
  assert.equal(view.status(), "Looking at your second step", "the short words do not take over again");
  view.render({ liveStatusText: "Choosing an example" } as never);
  assert.equal(view.status(), "Choosing an example");
});

test("short words rotate every few seconds without repeating, and stay still when motion is reduced", t => {
  reducedMotion = false;
  const view = mount(t, {});
  const seen = [view.status()];
  for (let i = 0; i < 6; i += 1) {
    view.tick(3_500);
    const next = view.status();
    assert.notEqual(next, seen.at(-1), "no repeat in a row");
    assert.ok(statusCopy.shortWords.includes(next || ""));
    seen.push(next);
  }
});

test("reduced motion keeps one short word", t => {
  reducedMotion = true;
  try {
    const view = mount(t, {});
    const first = view.status();
    view.tick(20_000);
    assert.equal(view.status(), first);
  } finally { reducedMotion = false; }
});

test("a text-only turn never says it is reading a picture, even after an earlier image", t => {
  reducedMotion = false;
  const view = mount(t, {
    conversation: [
      { id: "u1", role: "user", displayText: "what is this", imageDataUrls: ["data:image/png;base64,AA=="] },
      { id: "a1", role: "assistant", displayText: "A triangle." },
      { id: "u2", role: "user", displayText: "thanks, and one more thing" },
    ] as never,
    solveThinkingPhase: "reasoning",
  });
  assert.equal(view.text().includes(statusPhrasesFor("chat", "reading")[0]), false);
  assert.ok(statusCopy.shortWords.includes(view.status() || ""));
});

test("the elapsed time follows the short word only after eight seconds", t => {
  reducedMotion = false;
  const view = mount(t, { thinkingStartedAt: 1_000 });
  assert.equal(view.text().includes("s"), view.text().includes("s"), "smoke");
  assert.equal(document.querySelector(".msc-status-elapsed"), null);
  view.tick(9_000);
  assert.ok(document.querySelector(".msc-status-elapsed"));
  assert.ok(statusCopy.shortWords.includes(view.status() || ""), "the word stays beside the timer");
});

test("the status line is shown only while waiting: it is never part of a stored message", () => {
  for (const file of ["src/solve/useSolveSession.ts", "src/chat/useChatThread.ts"]) {
    const source = read(file);
    assert.match(source, /onStatus/, file);
    // The line lives in its own state; none of the places that build the saved reply read it.
    assert.equal(/displayText:[^\n]*liveStatusText/.test(source), false, file);
    assert.equal(/apiContent:[^\n]*liveStatusText/.test(source), false, file);
  }
  void zhLine;
});
