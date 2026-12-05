// Full application QA; every API response/account is synthetic, no external calls.
// STUDYWAM_PLAYWRIGHT_PATH=/path/to/playwright-core/index.mjs CHROME_PATH=/usr/bin/chromium
// node --experimental-strip-types test/browser/teaching-reply-5cd-driver.ts
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createTeachingReply5cdAppServer, TEACHING_REPLY_5CD_ORIGIN } from "./teaching-reply-5cd-app-server.ts";

const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const baselineSha = process.env.STUDYWAM_BASELINE_SHA;
const probeOnly = process.env.STUDYWAM_PROBE_ONLY === "1";
const stage = process.env.STUDYWAM_PHASE || (baselineSha ? "frozen-legacy" : "5c");
const pureProbeOnly = process.env.STUDYWAM_PURE_PROBE_ONLY === "1";
const legacy = !!baselineSha;
const output = process.env.STUDYWAM_SCREENSHOTS || "/tmp/studywam-teaching-reply-5cd";
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const sourceHashes: Record<string, string> = {};
for (const path of ["shared/teachingReply.ts", "shared/studyAnswerText.ts", "shared/diagramMessage.ts", "shared/diagramSpec.ts", "shared/historyTitle.ts", "shared/problemTranscript.ts", "src/ai/studyApi.ts", "src/solve/useSolveSession.ts", "src/chat/useChatThread.ts", "src/explain/useExplainSession.ts", "src/explain/contextPlanner.ts", "src/explain/streamingFeedback.ts", "src/ai/explainFeedbackProjection.ts",
  "src/ui/DiagramText.tsx", "src/ui/DiagramCard.tsx", "src/ui/WorkingLineTranscript.tsx", "src/ui/workingLineModel.ts", "src/ui/bounceMessageContext.ts", "src/ui/useBounceMotion.ts", "src/ui/diagramCard.css", "src/ui/diagramScene.ts", "src/ui/MathText.tsx", "src/ui/mathText.ts",
  "src/history.ts", "src/solve/prompts.ts", "test/browser/teaching-reply-5cd-app-server.ts", "test/browser/teaching-reply-5cd-app-bootstrap.ts", "test/browser/teaching-reply-5cd-driver.ts"]) {
  sourceHashes[path] = createHash("sha256").update(await readFile(path)).digest("hex");
}
await mkdir(output, { recursive: true });
const server = await createTeachingReply5cdAppServer(baselineSha);
const internalText = /node-eval|<\s*\/?\s*node(?:-[a-z]*)?|schemaVersion|"verdict"|"source"\s*:\s*"ai"/i;
const malformedNode = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
const validNode = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck","stuckPoint":"Compare the coordinates."}</node-evaluation>';
const started = new Date().toISOString();
const results: any[] = [];
let browser: any, activePage: any;
type Mode = "solve" | "chat" | "explain";

async function queue(page: any, text: string, extras: Record<string, unknown> = {}) {
  await page.evaluate((scenario: unknown) => (window as any).teachingReply5cdFixture.scenarios.push(scenario), { text, ...extras });
}
async function clean(page: any) {
  assert.doesNotMatch(await page.locator("body").innerText(), internalText);
  assert.deepEqual(await page.evaluate(() => (window as any).teachingReply5cdFixture.leaks), [], "transient internal text leaked");
}
async function metadataClean(page: any) {
  if (legacy) return;
  assert.doesNotMatch(await page.locator("body").innerText(), /<\/?(?:已正确待确认|题目原文)|Synthetic transcript|Title:\s*Synthetic probe title/i);
  assert.deepEqual(await page.evaluate(() => (window as any).teachingReply5cdFixture.metadataLeaks), [], "approved internal text leaked transiently");
}
async function finished(page: any, expected: string) {
  await page.waitForFunction((text: string) => {
    const send = document.querySelector(".msc-chat-send"), label = send?.getAttribute("aria-label");
    return document.body.innerText.includes(text) && send && label !== "Stop" && label !== "停止"
      && !document.querySelector(".msc-line-item-pending");
  }, expected);
  await clean(page);
}
async function composer(page: any, mode: Mode) {
  if (mode === "explain") {
    if (!await page.locator("details.paper-explain-followup").evaluate((el: HTMLDetailsElement) => el.open)) {
      await page.locator("details.paper-explain-followup > summary").click();
    }
    return page.locator(".msc-followup-composer input");
  }
  return page.locator(".msc-chat-composer textarea");
}
async function followup(page: any, mode: Mode, text: string) {
  await (await composer(page, mode)).fill(text);
  await page.locator(".msc-chat-send").click();
}
async function rawHistory(page: any): Promise<any[]> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("study-wam-local", 3);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, all = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
      all.onsuccess = () => { db.close(); resolve(all.result); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }));
}
async function saved(page: any, expected: string) {
  await page.waitForFunction((text: string) => new Promise<boolean>((resolve, reject) => {
    const request = indexedDB.open("study-wam-local", 3);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, all = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
      all.onsuccess = () => { db.close(); resolve(all.result.some(s => s.messages?.some((m: any) => m.role === "assistant" && String(m.displayText).includes(text)))); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }), expected);
  const records = await rawHistory(page);
  for (const session of records) for (const message of session.messages || []) if (message.role === "assistant") {
    assert.doesNotMatch(message.displayText, internalText);
    assert.doesNotMatch(message.displayText, /<\/?diagram>/, "saved body must not retain diagram markers");
  }
  return records.find(s => s.messages?.some((m: any) => m.role === "assistant" && String(m.displayText).includes(expected)));
}
async function requestContext(page: any, expectedSpec: unknown) {
  const request = await page.evaluate(() => (window as any).teachingReply5cdFixture.requests.at(-1));
  const assistants = request.messages.filter((m: any) => m.role === "assistant");
  assert.ok(assistants.some((m: any) => String(m.content).includes("<diagram>") && String(m.content).includes('"expr":"x"')), "restored diagram must re-enter context");
  const specs = assistants.flatMap((m: any) => [...String(m.content).matchAll(/<diagram>([\s\S]*?)<\/diagram>/g)].map(match => JSON.parse(match[1])));
  assert.ok(specs.some((spec: unknown) => JSON.stringify(spec) === JSON.stringify(expectedSpec)), "restored descriptor must match actual persisted spec");
  for (const message of assistants) assert.doesNotMatch(JSON.stringify(message.content), /node-eval|"source"\s*:\s*"ai"/, "internal node metadata must stay out of context");
  assert.ok(request.messages.some((m: any) => m.role === "user" && String(m.content).includes("1 < 2")), "ordinary student comparison must survive request");
  return request;
}
async function snapshot(page: any, path: string) {
  await clean(page);
  await page.screenshot({ path: `${output}/${path}.png` });
}
async function checkpoint(page: any, name: string, key: string, points: any[]) {
  // Hold SSE, then allow the existing 40ms delivery buffer and actual paints.
  await page.waitForTimeout(140);
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
  const dom = await page.evaluate(() => (window as any).teachingReply5cdFixture.readDom());
  await clean(page); await metadataClean(page);
  points.push({ name, dom });
  await page.screenshot({ path: `${output}/${name}-${key}.png` });
  return dom;
}
async function held(page: any, at?: number) {
  await page.waitForFunction((point: number | undefined) => (window as any).teachingReply5cdFixture.held
    && (point === undefined || (window as any).teachingReply5cdFixture.heldAt === point), at);
}
async function stop(page: any) {
  const before = await page.evaluate(() => (window as any).teachingReply5cdFixture.cancels);
  await page.locator(".msc-chat-send").click();
  await page.locator(".msc-confirm-dialog .msc-btn-primary").click();
  await page.waitForFunction((count: number) => (window as any).teachingReply5cdFixture.cancels > count, before);
  await page.waitForTimeout(150);
}
async function retry(page: any, mode: Mode, question: string) {
  if (mode === "explain") await followup(page, mode, question);
  else await page.locator(".msc-ai-error button").click();
}
function graphState(dom: any, state: string, count = 1) {
  assert.equal(dom.diagrams.filter((diagram: any) => diagram.state === state).length, count, JSON.stringify(dom));
}
async function pureGraph(page: any, mode: Mode, spec: unknown, key: string, points: any[]) {
  const raw = `<diagram>${JSON.stringify(spec)}</diagram>`;
  await queue(page, raw, { holdPoints: [9, raw.length] });
  await followup(page, mode, "Show only the given graph y=x, compare 1 < 2.");
  await held(page, 9);
  const drawing = await checkpoint(page, "pure-graph-pending", key, points);
  graphState(drawing, "drawing");
  assert.ok(drawing.waiting.some((item: any) => item.hidden !== "true"), "pure pending diagram must retain waiting status");
  await page.evaluate(() => (window as any).teachingReply5cdFixture.release());
  await held(page, raw.length);
  const closed = await checkpoint(page, "pure-graph-closed-stream", key, points);
  graphState(closed, "done");
  if (mode !== "solve") assert.match(closed.answerClass, /msc-answer-enter/, "pure completed diagram must retain answer animation class");
  else assert.doesNotMatch(closed.answerClass, /msc-answer-enter/, "solve keeps its proven 5b pure-graph presentation");
  await page.evaluate(() => (window as any).teachingReply5cdFixture.release());
  await page.waitForFunction(() => document.querySelector(".msc-chat-send")?.getAttribute("aria-label") !== "Stop"
    && document.querySelector(".msc-chat-send")?.getAttribute("aria-label") !== "停止" && (window as any).teachingReply5cdFixture.readDom().waiting.length === 0);
  const final = await checkpoint(page, "pure-graph-final", key, points);
  graphState(final, "done");
  assert.equal(final.waiting.length, 0);
  assert.equal(final.formulas.length, 0);
  return { drawing, closed, final };
}

async function behaviorProbe(page: any, mode: Mode, spec: unknown, key: string) {
  const checkpoints: any[] = [];
  const probeTail = `${key} Fixed probe tail.`;
  const probeText = `Visible formula $x^2$.\n<diagram>{}</diagram>\n<已正确待确认/>\n<题目原文 图形="无">Synthetic transcript 1 < 2.</题目原文>\n${probeTail}\nTitle: Synthetic probe title`;
  const stops = [probeText.indexOf("<diagram>"), probeText.indexOf("<diagram>") + 9,
    probeText.indexOf("</diagram>") + 10, probeText.indexOf("<已正确待确认/>") + "<已正确待确认/>".length,
    probeText.indexOf("</题目原文>") + "</题目原文>".length, probeText.length];
  const names = ["formula-stream", "empty-diagram-pending", "closed-invalid-diagram", "correct-marker-stream", "transcript-stream", "title-stream"];
  await queue(page, probeText, { holdPoints: stops });
  await followup(page, mode, "Probe the supplied formula and diagram; compare 1 < 2.");
  for (let i = 0; i < stops.length; i++) {
    await held(page, stops[i]);
    const dom = await checkpoint(page, names[i], key, checkpoints);
    assert.ok(dom.formulas.includes("x^2"), "stream must retain preceding formula");
    if (i === 1) graphState(dom, "drawing");
    if (i >= 2) graphState(dom, "failed", mode === "solve" ? 0 : 1);
    if (!legacy && i >= 3) assert.match(dom.text, /这道题你看起来做对了|Looks like you got this one right/i, "correct marker must become the established confirmation prompt");
    await page.evaluate(() => (window as any).teachingReply5cdFixture.release());
  }
  const clarification = new URL(page.url()).searchParams.get("locale") === "en" ? "Looks like you got this one right." : "这道题你看起来做对了";
  await finished(page, mode === "solve" ? clarification : probeTail);
  const markerSaved = await saved(page, mode === "solve" ? clarification : probeTail);
  if (mode === "solve") assert.doesNotMatch(markerSaved.messages.find((m: any) => String(m.displayText).includes(clarification)).displayText, /Fixed probe tail|Visible formula/);
  const markersFinal = await checkpoint(page, "markers-final", key, checkpoints);
  assert.equal(markersFinal.diagrams.length, 0, "invalid descriptor must disappear at final completion");
  if (mode === "solve") assert.equal(markersFinal.formulas.length, 0, "solve already replaces correct-marker final text with its established confirmation");
  else assert.ok(markersFinal.formulas.includes("x^2"));
  await pureGraph(page, mode, spec, key, checkpoints);

  // The migrated conversation modes preserve the failed card only live/stop.
  if (mode !== "solve") {
    await queue(page, "<diagram>{}</diagram>", { holdAfter: 21 });
    await followup(page, mode, "Show only the supplied diagram, compare 1 < 2.");
    await held(page);
    const invalidRequest = await page.evaluate(() => (window as any).teachingReply5cdFixture.requests.length);
    await page.waitForFunction((request: number) => (window as any).teachingReply5cdFixture.rafTrace.some((frame: any) => frame.request === request && frame.dom.diagrams.some((d: any) => d.state === "failed")
      && frame.dom.waiting.some((w: any) => w.motion === "gather")), invalidRequest);
    const invalidLive = await checkpoint(page, "pure-invalid-live", key, checkpoints);
    graphState(invalidLive, "failed");
    assert.match(invalidLive.answerClass, /msc-answer-enter/);
    const trace = await page.evaluate(() => (window as any).teachingReply5cdFixture.rafTrace);
    assert.ok(trace.some((frame: any) => frame.request === invalidRequest && frame.dom.diagrams.some((d: any) => d.state === "failed")
      && frame.dom.waiting.some((w: any) => w.motion === "gather")), "closed pure invalid graph must start old waiting gather transition");
    await stop(page);
    const invalidStop = await checkpoint(page, "pure-invalid-stop", key, checkpoints);
    graphState(invalidStop, "failed");
    assert.equal(invalidStop.waiting.length, 0);
    await page.waitForFunction(() => new Promise<boolean>((resolve, reject) => {
      const open = indexedDB.open("study-wam-local", 3);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, all = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
        all.onsuccess = () => { db.close(); resolve(all.result.some(s => {
          const last = s.messages?.at(-1);
          return last?.role === "assistant" && last.generationStatus === "incomplete" && !last.displayText && !last.diagrams?.length;
        })); };
        all.onerror = () => { db.close(); reject(all.error); };
      };
    }));
  }

  const failureQuestion = `${key} Keep this graph for a later retry, 1 < 2.`;
  const failureTail = `${key} Failed graph retained.`;
  const failedText = `Retained $x^2$.\n<diagram>${JSON.stringify(spec)}</diagram>\n${failureTail}`;
  await queue(page, failedText, { finish: "error", holdAfter: failedText.length });
  await followup(page, mode, failureQuestion); await held(page);
  graphState(await checkpoint(page, "complete-graph-before-error", key, checkpoints), "done");
  await page.evaluate(() => (window as any).teachingReply5cdFixture.release());
  await finished(page, failureTail);
  const failedSaved = await saved(page, failureTail);
  const failedMessage = failedSaved.messages.find((m: any) => String(m.displayText).includes(failureTail));
  assert.equal(failedMessage.generationStatus, "incomplete"); assert.equal(failedMessage.diagrams?.length, 1);
  graphState(await checkpoint(page, "failed-graph-retained", key, checkpoints), "done");
  const count = await page.evaluate(() => (window as any).teachingReply5cdFixture.requests.length);
  await queue(page, failedText, { finish: "error", holdPoints: [0] });
  await retry(page, mode, failureQuestion); await held(page, 0);
  const sameRetry = await checkpoint(page, "same-session-retry-before-delta", key, checkpoints);
  graphState(sameRetry, "done"); assert.ok(sameRetry.formulas.includes("x^2"));
  await page.evaluate(() => (window as any).teachingReply5cdFixture.release());
  await finished(page, failureTail); await saved(page, failureTail);
  assert.equal(await page.evaluate(() => (window as any).teachingReply5cdFixture.requests.length), count + 1);
  const beforeReloadTrace = await page.evaluate(() => (window as any).teachingReply5cdFixture.rafTrace);
  const settings = new URL(page.url()).search;
  await page.goto(`${TEACHING_REPLY_5CD_ORIGIN}/history${settings}`);
  await page.locator(".msc-history-card-open").first().click();
  await finished(page, failureTail);
  assert.equal(await page.evaluate(() => (window as any).teachingReply5cdFixture.requests.length), 0);
  graphState(await checkpoint(page, "history-restored-graph", key, checkpoints), "done");
  const retryTail = `${key} Retried graph complete.`;
  await queue(page, `New reply.\n<diagram>${JSON.stringify(spec)}</diagram>\n${retryTail}`, { holdPoints: [0] });
  await retry(page, mode, failureQuestion); await held(page, 0);
  const restoredRetry = await checkpoint(page, "history-retry-before-delta", key, checkpoints);
  // Solve already preserves structured drafts; chat/explain retain their old reopened-history behavior.
  assert.equal(restoredRetry.diagrams.length, mode === "solve" ? 1 : 0);
  assert.ok(restoredRetry.formulas.includes("x^2"));
  await page.evaluate(() => (window as any).teachingReply5cdFixture.release());
  await finished(page, retryTail); await saved(page, retryTail);
  graphState(await checkpoint(page, "history-retry-final", key, checkpoints), "done");
  assert.equal(await page.evaluate(() => (window as any).teachingReply5cdFixture.requests.length), 1);
  const trace = [...beforeReloadTrace, ...(await page.evaluate(() => (window as any).teachingReply5cdFixture.rafTrace))];
  await writeFile(`${output}/raf-${key}.json`, JSON.stringify(trace, null, 2));
  return { checkpoints, frameCount: trace.length };
}

try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"] });
  const minimal = probeOnly || pureProbeOnly;
  const widths = minimal ? [1280] : [1280, 390];
  for (const width of widths) for (const theme of (minimal ? ["day"] : ["day", "night"])) for (const locale of (minimal ? ["zh"] : ["zh", "en"])) {
    const height = width === 390 ? 844 : 900, en = locale === "en", key = `${width}-${theme}-${locale}`;
    const config: any = { width, height, theme, locale, modes: [] }; results.push(config);
    for (const mode of (minimal ? ["chat", "explain"] : ["solve", "chat", "explain"]) as Mode[]) {
      const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
      const page = await context.newPage(); activePage = page; page.setDefaultTimeout(20_000);
      const errors: string[] = [], blockedExternal: string[] = [];
      page.on("pageerror", (error: Error) => errors.push(error.message));
      page.on("console", (message: any) => {
        const expected = /manual-payment/.test(message.location().url) && /status of 403/.test(message.text());
        if (message.type() === "error" && !expected) errors.push(message.text());
      });
      await context.route("**/*", async (route: any) => {
        if (new URL(route.request().url()).origin === TEACHING_REPLY_5CD_ORIGIN) await route.continue();
        else { blockedExternal.push(route.request().url()); await route.abort(); }
      });
      const url = (path = "/") => `${TEACHING_REPLY_5CD_ORIGIN}${path}?theme=${theme}&locale=${locale}${legacy ? "&legacy=1" : ""}`;
      const caseKey = `${key}-${mode}`;
      const problem = `${caseKey}: ${en ? "Given y=x, draw the line and compare 1 < 2." : "已知 y=x，请画直线并比较 1 < 2。"}`;
      const spec = { schemaVersion: 1, type: "plot", title: en ? "Given line" : "题设直线",
        alt: en ? "The given line y equals x." : "题设直线 y 等于 x。", x: [0, 2], y: [0, 2], axes: { x: "x", y: "y" },
        fns: [{ expr: "x", label: en ? "Given relation" : "题设关系", role: "given" }] };
      const firstTail = `${caseKey} ${en ? "Compare coordinates on the given line." : "在题设直线上比较坐标。"}`;
      const graphText = `${en ? "Use the relation stated in the question." : "使用题目给出的关系。"}\n${malformedNode}\n<diagram>${JSON.stringify(spec)}</diagram>\n${firstTail}\n${malformedNode}`;
      await page.goto(url(mode === "solve" ? "/" : `/${mode}`));
      await page.locator(".msc-app").waitFor();
      if (width === 390) {
        await page.locator(".msc-mobile-menu").click();
        await page.locator(".msc-nav-drawer").waitFor();
        await page.keyboard.press("Escape");
        await page.locator(".msc-nav-drawer").waitFor({ state: "detached" });
      } else await page.locator(".msc-desktop-sidebar").waitFor();
      if (mode === "explain") {
        const input = page.locator("#explain-problem-input");
        const toggle = page.locator(".msc-problem-bar-toggle-button");
        await toggle.waitFor();
        if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
        await input.waitFor();
        await input.fill(problem);
        await page.locator(".msc-explanation-input").fill(en ? "I used y=x to compare the two coordinates." : "我使用 y=x 比较两个坐标。");
        await queue(page, JSON.stringify({ verdict: en ? "Check the coordinate comparison." : "检查坐标比较。",
          correct: [en ? "You used the given relation." : "你使用了题设关系。"], missed: [en ? "State the two coordinates." : "写出两个坐标。"],
          next: en ? "Compare their values." : "比较它们的值。", score: { earned: 2, total: 4 }, annotations: [] }));
        await page.locator(".msc-session-primary").click();
        await page.locator(".msc-feedback-grid").waitFor();
        await page.locator(".msc-feedback-score-badge").waitFor();
        assert.equal(await page.locator(".msc-feedback-score-badge").innerText(), "2/4");
      }
      if (pureProbeOnly) {
        const checkpoints: any[] = [];
        await pureGraph(page, mode, spec, caseKey, checkpoints);
        const trace = await page.evaluate(() => (window as any).teachingReply5cdFixture.rafTrace);
        await writeFile(`${output}/raf-${caseKey}.json`, JSON.stringify(trace, null, 2));
        assert.deepEqual(errors, []); assert.deepEqual(blockedExternal, []);
        config.modes.push({ mode, pass: true, checkpoints, frameCount: trace.length, scope: stage, errors, blockedExternal });
        await context.close(); continue;
      }
      if (probeOnly) {
        const probe = await behaviorProbe(page, mode, spec, caseKey);
        assert.deepEqual(errors, []); assert.deepEqual(blockedExternal, []);
        config.modes.push({ mode, pass: true, ...probe, scope: stage, errors, blockedExternal });
        console.log(JSON.stringify({ config: key, mode, pass: true, checkpoints: probe.checkpoints.length, frames: probe.frameCount }));
        await context.close(); continue;
      }
      await queue(page, graphText, { holdAfter: graphText.indexOf("<diagram>") + "<diagram>".length });
      if (mode === "solve") {
        await page.locator(".msc-home-composer textarea").fill(problem);
        await page.locator(".msc-home-send").click();
      } else await followup(page, mode, problem);
      await page.waitForFunction(() => (window as any).teachingReply5cdFixture.held);
      await page.locator('.msc-diagram[data-state="drawing"] .msc-diagram-pending').waitFor();
      assert.equal(await page.locator(".msc-chat-send").getAttribute("aria-label"), en ? "Stop" : "停止", "real UI locale must match matrix");
      assert.equal(await page.locator(".msc-diagram svg").count(), 0);
      await snapshot(page, `pending-${caseKey}`);
      await page.evaluate(() => (window as any).teachingReply5cdFixture.release());
      await finished(page, firstTail);
      assert.equal(await page.locator('.msc-diagram[data-state="done"] svg[role="img"]').count(), 1);
      assert.doesNotMatch(await page.locator('.msc-diagram svg[role="img"]').evaluate((el: SVGElement) => el.outerHTML), /NaN|Infinity/);
      assert.equal(await page.locator("[data-node-state=stuck]").count(), 0, "malformed metadata cannot fabricate node evaluation");
      const firstSaved = await saved(page, firstTail);
      const diagram = firstSaved.messages.find((m: any) => m.diagrams?.length)?.diagrams;
      assert.equal(diagram.length, 1);
      assert.equal(diagram[0].spec.fns[0].expr, "x");
      assert.ok(diagram[0].at > 0);
      const geometry = await page.evaluate(() => ({ documentWidth: document.documentElement.scrollWidth, viewport: innerWidth,
        height: innerHeight, renderedTheme: document.querySelector(".msc-app")?.getAttribute("data-theme"),
        sidebar: [...document.querySelectorAll(".msc-desktop-sidebar")].some(el => el.getClientRects().length > 0),
        mobileMenu: [...document.querySelectorAll(".msc-mobile-menu")].some(el => el.getClientRects().length > 0),
        composer: [...document.querySelectorAll(".msc-chat-composer")].some(el => el.getClientRects().length > 0) }));
      assert.ok(geometry.documentWidth <= width + 1, JSON.stringify(geometry));
      assert.equal(geometry.height, height); assert.equal(geometry.renderedTheme, theme); assert.ok(geometry.composer);
      if (mode === "explain") assert.ok(firstSaved.feedbackRaw, "initial explain feedback must persist with followup history");
      await snapshot(page, `complete-${caseKey}`);

      const stoppedPrefix = `${caseKey} ${en ? "Stopped reply prefix." : "中途停止的回答正文。"}`;
      const stoppedText = `${stoppedPrefix}\n${malformedNode}\n<diagram>{"schemaVersion":1`;
      await queue(page, stoppedText, { holdAfter: stoppedText.length });
      await followup(page, mode, en ? "Start another graph, then stop this response." : "再画一张图，然后停止这次回答。");
      await page.waitForFunction(() => (window as any).teachingReply5cdFixture.held);
      await page.locator(".msc-diagram-pending").waitFor();
      await page.locator(".msc-chat-send").click();
      await page.locator(".msc-confirm-dialog .msc-btn-primary").click();
      await page.waitForFunction(() => (window as any).teachingReply5cdFixture.cancels === 1);
      await page.locator(".msc-diagram-pending").waitFor({ state: "detached" });
      const stoppedSaved = await saved(page, stoppedPrefix);
      const incomplete = stoppedSaved.messages.find((m: any) => String(m.displayText).includes(stoppedPrefix));
      assert.equal(incomplete.generationStatus, "incomplete");
      assert.equal(incomplete.diagrams?.length || 0, 0, "partial descriptor must not be saved as graph");
      await snapshot(page, `stopped-${caseKey}`);

      // Full reload; neither seed nor rewrite IDB. Each mode has its own browser context.
      await page.goto(url("/history"));
      await page.locator(".msc-history-card-open").first().click();
      await finished(page, stoppedPrefix);
      assert.equal(await page.evaluate(() => (window as any).teachingReply5cdFixture.requests.length), 0);
      assert.equal(await page.locator('.msc-diagram[data-state="done"] svg[role="img"]').count(), 1);
      const restored = await saved(page, firstTail);
      assert.equal(restored.id, firstSaved.id, "history must resume original session");
      assert.deepEqual(restored.messages.find((m: any) => m.diagrams?.length)?.diagrams, diagram);
      const finalTail = `${caseKey} ${en ? "Words and a table are enough for this turn." : "这一轮用文字和表格即可。"}`;
      const finalText = `| x | y |\n| --- | --- |\n| 1 | 1 |\n| 2 | 2 |\n\n${finalTail}\n${validNode}`;
      await queue(page, finalText);
      await followup(page, mode, en ? "Use words and a table for 1 < 2; no new graph needed." : "用文字和表格比较 1 < 2，不需要新图。");
      await finished(page, finalTail);
      const request = await requestContext(page, diagram[0].spec);
      assert.equal(request.mode, mode);
      const finalSaved = await saved(page, finalTail);
      const finalMessage = finalSaved.messages.find((m: any) => String(m.displayText).includes(finalTail));
      assert.equal(finalMessage.diagrams, undefined);
      const finalBody = page.locator("[data-study-message-id]").filter({ hasText: finalTail });
      assert.equal(await finalBody.count(), 1);
      assert.equal(await finalBody.locator(".msc-diagram").count(), 0, "text/table response must not render a new graph");
      // Existing rich text supports a small Markdown subset, not HTML tables.
      // Verify both pipe-table rows remain visible without widening this batch.
      assert.match(await finalBody.innerText(), /\|\s*1\s*\|\s*1\s*\|[\s\S]*\|\s*2\s*\|\s*2\s*\|/);
      if (mode === "solve") {
        assert.equal(finalMessage.evaluation?.verdict, "stuck");
        const users = finalSaved.messages.filter((m: any) => m.role === "user");
        assert.equal(finalMessage.evaluation?.targetMessageId, users.at(-1).id, "evaluation must bind actual current student message");
      } else assert.equal(finalMessage.evaluation, undefined, "legacy modes must not gain solve node judgement");
      assert.ok((await page.locator("body").innerText()).includes("1 < 2"));
      await snapshot(page, `history-followup-${caseKey}`);
      const behavior = await behaviorProbe(page, mode, spec, caseKey);
      const unmocked = await page.evaluate(() => (window as any).teachingReply5cdFixture.unmocked);
      assert.deepEqual(unmocked, []); assert.deepEqual(errors, []); assert.deepEqual(blockedExternal, []);
      config.modes.push({ mode, pass: true, geometry, ...behavior, savedSessionId: finalSaved.id, savedMessageCount: finalSaved.messages.length,
        checks: ["real AppShell", "character SSE", "malformed internal node hidden", "pending graph", "final graph", "actual IDB spec/position",
          "stop confirmation and abort", "incomplete saved", "history reload zero requests", "restored diagram in request", "text/table no new graph",
          "ordinary mathematical comparison", mode === "solve" ? "strict current-turn evaluation" : "legacy evaluation unchanged", "approved metadata cleaned", "formula retained", "pure graph waiting/animation", "invalid graph live/stop compatibility", "failure/same-session retry", "history retry before first delta"],
        errors, unmocked, blockedExternal });
      console.log(JSON.stringify({ config: key, mode, pass: true, geometry }));
      await context.close();
    }
  }
  for (const [path, hash] of Object.entries(sourceHashes)) assert.equal(createHash("sha256").update(await readFile(path)).digest("hex"), hash, `accepted source drifted: ${path}`);
  const baselineHashes: Record<string, string> = {};
  if (baselineSha) for (const path of Object.keys(sourceHashes).filter(path => !path.startsWith("test/") && path !== "src/ai/explainFeedbackProjection.ts")) {
    baselineHashes[path] = createHash("sha256").update(execFileSync("git", ["show", `${baselineSha}:${path}`])).digest("hex");
  }
  await writeFile(`${output}/report.json`, JSON.stringify({ started, completed: new Date().toISOString(), revision, baselineSha: baselineSha || null, stage, probeOnly, pureProbeOnly, sourceHashes, baselineHashes, sourceUnchanged: true,
    chromium: browser.version(), source: "mock full application; no production/model acceptance", results }, null, 2));
  console.log(`PASS ${results.length} configurations, ${results.reduce((n, config) => n + config.modes.length, 0)} mode flows`);
} catch (error) {
  console.error(error);
  if (activePage && !activePage.isClosed()) {
    await activePage.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
    await writeFile(`${output}/failure-body.txt`, await activePage.locator("body").innerText().catch(() => ""));
    await writeFile(`${output}/failure-fixture.json`, JSON.stringify(await activePage.evaluate(() => (window as any).teachingReply5cdFixture).catch(() => null), null, 2));
  }
  await writeFile(`${output}/report-failure.json`, JSON.stringify({ started, completed: new Date().toISOString(), revision, baselineSha, results, error: String(error) }, null, 2));
  process.exitCode = 1;
} finally {
  await browser?.close(); await server.close();
}
