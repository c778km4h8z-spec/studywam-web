// Full application QA; every API response/account is synthetic, no external calls.
// STUDYWAM_PLAYWRIGHT_PATH=/path/to/playwright-core/index.mjs CHROME_PATH=/usr/bin/chromium
// node --experimental-strip-types test/browser/teaching-reply-5b-driver.ts
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createTeachingReply5bAppServer, TEACHING_REPLY_5B_ORIGIN } from "./teaching-reply-5b-app-server.ts";

const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const baselineSha = process.env.STUDYWAM_BASELINE_SHA;
const output = process.env.STUDYWAM_SCREENSHOTS || "/tmp/studywam-teaching-reply-5b";
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const sourceHashes: Record<string, string> = {};
for (const path of ["shared/teachingReply.ts", "shared/historyTitle.ts", "shared/problemTranscript.ts", "src/ai/studyApi.ts", "src/solve/useSolveSession.ts",
  "src/history.ts", "src/solve/prompts.ts", "test/browser/teaching-reply-5b-app-server.ts", "test/browser/teaching-reply-5b-app-bootstrap.ts", "test/browser/teaching-reply-5b-driver.ts"]) {
  sourceHashes[path] = createHash("sha256").update(await readFile(path)).digest("hex");
}
await mkdir(output, { recursive: true });
const server = await createTeachingReply5bAppServer(baselineSha);
const internalText = /node-eval|<\s*\/?\s*node(?:-[a-z]*)?|schemaVersion|"verdict"|"source"\s*:\s*"ai"/i;
const malformedNode = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
const validNode = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck","stuckPoint":"Compare the coordinates."}</node-evaluation>';
const started = new Date().toISOString();
const results: any[] = [];
let browser: any, activePage: any;
type Mode = "solve" | "chat" | "explain";

async function queue(page: any, text: string, extras: Record<string, unknown> = {}) {
  await page.evaluate((scenario: unknown) => (window as any).teachingReply5bFixture.scenarios.push(scenario), { text, ...extras });
}
async function clean(page: any) {
  assert.doesNotMatch(await page.locator("body").innerText(), internalText);
  assert.deepEqual(await page.evaluate(() => (window as any).teachingReply5bFixture.leaks), [], "transient internal text leaked");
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
  const request = await page.evaluate(() => (window as any).teachingReply5bFixture.requests.at(-1));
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

try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"] });
  const widths = baselineSha ? [1280] : [1280, 390];
  for (const width of widths) for (const theme of (baselineSha ? ["day"] : ["day", "night"])) for (const locale of (baselineSha ? ["zh"] : ["zh", "en"])) {
    const height = width === 390 ? 844 : 900, en = locale === "en", key = `${width}-${theme}-${locale}`;
    const config: any = { width, height, theme, locale, modes: [] }; results.push(config);
    for (const mode of ["solve", "chat", "explain"] as Mode[]) {
      const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
      const page = await context.newPage(); activePage = page; page.setDefaultTimeout(20_000);
      const errors: string[] = [], blockedExternal: string[] = [];
      page.on("pageerror", (error: Error) => errors.push(error.message));
      page.on("console", (message: any) => {
        const expected = /manual-payment/.test(message.location().url) && /status of 403/.test(message.text());
        if (message.type() === "error" && !expected) errors.push(message.text());
      });
      await context.route("**/*", async (route: any) => {
        if (new URL(route.request().url()).origin === TEACHING_REPLY_5B_ORIGIN) await route.continue();
        else { blockedExternal.push(route.request().url()); await route.abort(); }
      });
      const url = (path = "/") => `${TEACHING_REPLY_5B_ORIGIN}${path}?theme=${theme}&locale=${locale}`;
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
      await queue(page, graphText, { holdAfter: graphText.indexOf("<diagram>") + "<diagram>".length });
      if (mode === "solve") {
        await page.locator(".msc-home-composer textarea").fill(problem);
        await page.locator(".msc-home-send").click();
      } else await followup(page, mode, problem);
      await page.waitForFunction(() => (window as any).teachingReply5bFixture.held);
      await page.locator('.msc-diagram[data-state="drawing"] .msc-diagram-pending').waitFor();
      assert.equal(await page.locator(".msc-chat-send").getAttribute("aria-label"), en ? "Stop" : "停止", "real UI locale must match matrix");
      assert.equal(await page.locator(".msc-diagram svg").count(), 0);
      await snapshot(page, `pending-${caseKey}`);
      await page.evaluate(() => (window as any).teachingReply5bFixture.release());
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
      await page.waitForFunction(() => (window as any).teachingReply5bFixture.held);
      await page.locator(".msc-diagram-pending").waitFor();
      await page.locator(".msc-chat-send").click();
      await page.locator(".msc-confirm-dialog .msc-btn-primary").click();
      await page.waitForFunction(() => (window as any).teachingReply5bFixture.cancels === 1);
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
      assert.equal(await page.evaluate(() => (window as any).teachingReply5bFixture.requests.length), 0);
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
      const unmocked = await page.evaluate(() => (window as any).teachingReply5bFixture.unmocked);
      assert.deepEqual(unmocked, []); assert.deepEqual(errors, []); assert.deepEqual(blockedExternal, []);
      config.modes.push({ mode, pass: true, geometry, savedSessionId: finalSaved.id, savedMessageCount: finalSaved.messages.length,
        checks: ["real AppShell", "character SSE", "malformed internal node hidden", "pending graph", "final graph", "actual IDB spec/position",
          "stop confirmation and abort", "incomplete saved", "history reload zero requests", "restored diagram in request", "text/table no new graph",
          "ordinary mathematical comparison", mode === "solve" ? "strict current-turn evaluation" : "legacy evaluation unchanged"],
        errors, unmocked, blockedExternal });
      console.log(JSON.stringify({ config: key, mode, pass: true, geometry }));
      await context.close();
    }
  }
  await writeFile(`${output}/report.json`, JSON.stringify({ started, completed: new Date().toISOString(), revision, baselineSha: baselineSha || null, sourceHashes,
    chromium: browser.version(), source: "mock full application; no production/model acceptance", results }, null, 2));
  console.log(`PASS ${results.length} configurations, ${results.reduce((n, config) => n + config.modes.length, 0)} mode flows`);
} catch (error) {
  console.error(error);
  if (activePage && !activePage.isClosed()) {
    await activePage.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
    await writeFile(`${output}/failure-body.txt`, await activePage.locator("body").innerText().catch(() => ""));
    await writeFile(`${output}/failure-fixture.json`, JSON.stringify(await activePage.evaluate(() => (window as any).teachingReply5bFixture).catch(() => null), null, 2));
  }
  await writeFile(`${output}/report-failure.json`, JSON.stringify({ started, completed: new Date().toISOString(), revision, baselineSha, results, error: String(error) }, null, 2));
  process.exitCode = 1;
} finally {
  await browser?.close(); await server.close();
}
