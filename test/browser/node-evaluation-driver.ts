// Run: STUDYWAM_PLAYWRIGHT_PATH=/path/to/playwright-core/index.mjs CHROME_PATH=/usr/bin/chromium
//      node --experimental-strip-types test/browser/node-evaluation-driver.ts
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createNodeEvaluationAppServer, NODE_EVALUATION_ORIGIN } from "./node-evaluation-app-server.ts";

const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const output = process.env.STUDYWAM_SCREENSHOTS || "/tmp/studywam-node-evaluation";
await mkdir(output, { recursive: true });
const server = await createNodeEvaluationAppServer();
const internalText = /node-eval|<\s*\/?\s*node(?:-[a-z]*)?|schemaVersion|"verdict"|"source"\s*:\s*"ai"/i;
// Separately reproduce the existing duplicate HTTP request issue. Default matrix
// uses one user click and does not claim that server billing is duplicated.
const doubleRetry = process.env.STUDYWAM_QA_DOUBLE_RETRY === "1";
const marker = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
const sample = `Fixture opening.\n${marker}\nFixture clean tail. Comparison: 2 < 3.`;
const results: Record<string, unknown>[] = [];
let browser: any;
let activePage: any;

async function rawHistory(page: any): Promise<any[]> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("study-wam-local", 3);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const all = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
      all.onsuccess = () => { db.close(); resolve(all.result); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }));
}

async function queue(page: any, text: string, extras: Record<string, unknown> = {}) {
  await page.evaluate((scenario: unknown) => (window as any).nodeEvaluationFixture.scenarios.push(scenario), { text, ...extras });
}

async function cleanRendered(page: any) {
  assert.doesNotMatch(await page.locator("body").innerText(), internalText);
  assert.deepEqual(await page.evaluate(() => (window as any).nodeEvaluationFixture.leaks), [], "transient rendered metadata leaked");
}

async function assistantRequestsClean(page: any) {
  const requests = await page.evaluate(() => (window as any).nodeEvaluationFixture.requests);
  for (const request of requests) {
    for (const message of request.messages || []) if (message.role === "assistant") {
      assert.doesNotMatch(JSON.stringify(message.content), internalText, "assistant request context contains metadata");
    }
  }
}

async function savedAssistantClean(page: any, expected?: string) {
  if (expected) {
    await page.waitForFunction((text: string) => new Promise<boolean>((resolve, reject) => {
      const request = indexedDB.open("study-wam-local", 3);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const all = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
        all.onsuccess = () => { db.close(); resolve(all.result.some(session => session.messages?.some((message: any) =>
          message.role === "assistant" && String(message.displayText).includes(text)))); };
        all.onerror = () => { db.close(); reject(all.error); };
      };
    }), expected);
  }
  const records = await rawHistory(page);
  assert.ok(records.length > 0, "history must actually be persisted");
  for (const session of records) for (const message of session.messages || []) {
    if (message.role === "assistant") assert.doesNotMatch(String(message.displayText), internalText);
  }
  return records;
}

async function finished(page: any, expected: string) {
  await page.waitForFunction((text: string) => {
    const send = document.querySelector(".msc-chat-send");
    const label = send?.getAttribute("aria-label");
    return document.body.innerText.includes(text) && send && label !== "Stop" && label !== "停止"
      && !document.querySelector(".msc-line-item-pending");
  }, expected);
  await cleanRendered(page);
}

async function followup(page: any, text: string) {
  await page.locator(".msc-chat-composer textarea").fill(text);
  await page.locator(".msc-chat-send").click();
}

try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"] });
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) {
    const context = await browser.newContext({ viewport: { width, height: 950 }, serviceWorkers: "block" });
    const page = await context.newPage();
    activePage = page;
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    const blockedExternal: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: any) => {
      const expectedAdminDenial = /manual-payment/.test(message.location().url)
        && /status of 403/.test(message.text());
      if (message.type() === "error" && !expectedAdminDenial) errors.push(message.text());
    });
    await context.route("**/*", async (route: any) => {
      if (new URL(route.request().url()).origin === NODE_EVALUATION_ORIGIN) await route.continue();
      else { blockedExternal.push(route.request().url()); await route.abort(); }
    });
    const url = (path = "/") => `${NODE_EVALUATION_ORIGIN}${path}?theme=${theme}&locale=${locale}`;
    await page.goto(url());
    await page.locator(".msc-home-composer textarea").waitFor();
    const problem = "Given 2 < 3, solve x + 2 = 5.";
    const hiddenTitle = 'Hidden title prefix.<node-evaluation">{"schemaVersion":1\nTitle: {"source":"ai","verdict":"stuck"}';
    await queue(page, hiddenTitle);
    await page.locator(".msc-home-composer textarea").fill(problem);
    await page.locator(".msc-home-send").click();
    await finished(page, "Hidden title prefix.");
    const titleRecords = await savedAssistantClean(page, "Hidden title prefix.");
    for (const record of titleRecords) {
      assert.doesNotMatch(String(record.title), internalText, "first-reply hidden Title must not become a visible history title");
      assert.ok(String(record.title).startsWith("Given"), "safe title must use the original question fallback");
    }
    await page.goto(url());
    await page.locator(".msc-home-composer textarea").waitFor();
    const holdAfter = sample.indexOf('"verdict"');
    await queue(page, sample, { holdAfter });
    await page.locator(".msc-home-composer textarea").fill(problem);
    await page.locator(".msc-home-send").click();
    await page.waitForFunction(() => (window as any).nodeEvaluationFixture.held);
    await page.waitForFunction(() => document.body.innerText.includes("Fixture opening."));
    assert.ok((await page.locator("body").innerText()).includes("2 < 3"), "student comparison must survive");
    await cleanRendered(page);
    const streamed = await page.evaluate(() => ({ deltas: (window as any).nodeEvaluationFixture.deltaCount,
      mutations: (window as any).nodeEvaluationFixture.mutations }));
    assert.equal(streamed.deltas, holdAfter, "held midway through metadata after individual character deltas");
    await page.evaluate(() => (window as any).nodeEvaluationFixture.release());
    await finished(page, "Fixture clean tail.");
    assert.ok((await page.locator("body").innerText()).includes("Comparison: 2 < 3."), "assistant comparison must survive");
    assert.equal(await page.locator("[data-node-state=stuck]").count(), 0, "malformed marker must not fabricate a judgement");
    await page.waitForFunction((count: number) => (window as any).nodeEvaluationFixture.deltaCount >= count, sample.length);
    await savedAssistantClean(page, "Fixture clean tail.");
    const geometry = await page.evaluate(() => ({ width: document.documentElement.scrollWidth,
      nav: document.querySelectorAll("nav").length,
      sidebarVisible: [...document.querySelectorAll(".msc-sidebar,.msc-desktop-sidebar")].some(el => el.getClientRects().length > 0),
      bottomVisible: [...document.querySelectorAll(".msc-bottom-nav")].some(el => el.getClientRects().length > 0) }));
    assert.ok(geometry.width <= width + 1, JSON.stringify(geometry));
    assert.ok(geometry.nav > 0, "complete application navigation must be present");
    await page.screenshot({ path: `${output}/complete-${width}-${theme}-${locale}.png` });

    await queue(page, `Text follow-up clean.\n${marker}`);
    const studentFollowup = "I used 2 < 3 and x > 1.";
    await followup(page, studentFollowup);
    await finished(page, "Text follow-up clean.");
    await assistantRequestsClean(page);
    const textRequest = await page.evaluate(() => (window as any).nodeEvaluationFixture.requests.at(-1));
    assert.ok(textRequest.messages.some((message: any) => message.role === "user" && message.content === studentFollowup));

    const stopText = 'Stop prefix.\n<node-evaluation " >{"schemaVersion":1,"source":"ai","verdict":"stuck"';
    await queue(page, stopText, { holdAfter: stopText.length });
    await followup(page, "Stop this synthetic turn.");
    await page.waitForFunction(() => (window as any).nodeEvaluationFixture.held);
    await cleanRendered(page);
    await page.locator(".msc-chat-send").click();
    await page.waitForFunction(() => document.querySelector(".msc-confirm-dialog") || document.querySelector(".msc-ai-error button"));
    assert.equal(await page.locator(".msc-confirm-dialog .msc-btn-primary").count(), 1, "ordinary account must confirm stopping");
    await page.locator(".msc-confirm-dialog .msc-btn-primary").click();
    await page.locator(".msc-ai-error button:not(:disabled)").waitFor();
    await cleanRendered(page);
    const stoppedRecords = await savedAssistantClean(page, "Stop prefix.");
    assert.ok(stoppedRecords.some(session => session.messages?.some((message: any) => message.generationStatus === "incomplete")));
    assert.equal(await page.evaluate(() => (window as any).nodeEvaluationFixture.cancels), 1);
    const beforeRetry = await page.evaluate(() => (window as any).nodeEvaluationFixture.requests.length);
    await queue(page, `Retry completed clean.\n${marker}`);
    if (doubleRetry) {
      await page.locator(".msc-ai-error button").evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
      await page.waitForFunction((before: number) => (window as any).nodeEvaluationFixture.requests.length >= before + 1, beforeRetry);
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
      assert.equal(await page.evaluate(() => (window as any).nodeEvaluationFixture.requests.length), beforeRetry + 1,
        "simultaneous retry clicks produced duplicate HTTP requests (billing not assessed)");
    } else await page.locator(".msc-ai-error button").click();
    await finished(page, "Retry completed clean.");
    assert.equal(await page.evaluate(() => (window as any).nodeEvaluationFixture.requests.length), beforeRetry + 1, "one retry must create one request");
    await assistantRequestsClean(page);
    await savedAssistantClean(page, "Retry completed clean.");

    await queue(page, 'Failure prefix.\n<node-evaluation">{"schemaVersion":', { finish: "error" });
    await followup(page, "Fail this synthetic turn.");
    await page.locator(".msc-ai-error button:not(:disabled)").waitFor();
    await cleanRendered(page);
    await savedAssistantClean(page, "Failure prefix.");
    await queue(page, "Failure retry clean.");
    await page.locator(".msc-ai-error button").click();
    await finished(page, "Failure retry clean.");

    await page.goto(url("/history"));
    await page.locator(".msc-history-card-open").first().waitFor();
    await page.locator(".msc-history-card-open").first().click();
    await finished(page, "Failure retry clean.");
    assert.equal(await page.evaluate(() => (window as any).nodeEvaluationFixture.requests.length), 0, "history reopening must not generate");
    await cleanRendered(page);

    // Seed the old malformed row through raw IDB, bypassing every new write cleaner.
    await page.evaluate((badText: string) => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("study-wam-local", 3);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const ownerId = "notebooks-local-acceptance";
        const tx = db.transaction("study-sessions", "readwrite");
        tx.objectStore("study-sessions").put({ id: `session:${ownerId}:legacy-qa`, localId: "legacy-qa", ownerId,
          title: "Legacy QA", problem: "Old 2 < 3 question", historyType: "solve", subject: "math", createdAt: "2026-10-10T01:00:00Z", updatedAt: "2026-10-10T23:00:00Z", hadImage: false,
          messages: [{ id: "legacy-user", role: "user", displayText: "Old 2 < 3 question", hadImage: false },
            { id: "legacy-assistant", role: "assistant", displayText: badText, hadImage: false }] });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      };
    }), `Legacy safe reply.\n${marker}\nLegacy tail.`);
    await page.goto(url("/history"));
    await page.locator(".msc-history-card-open").filter({ hasText: "Legacy QA" }).click();
    await finished(page, "Legacy safe reply.");
    assert.equal(await page.evaluate(() => (window as any).nodeEvaluationFixture.requests.length), 0);
    const legacyRaw = (await rawHistory(page)).find(record => record.localId === "legacy-qa");
    assert.match(legacyRaw.messages[1].displayText, internalText, "read cleanup must preserve original stored evidence without migration");
    await queue(page, `Legacy follow-up clean.\n${marker}`);
    await followup(page, "Continue with 2 < 3.");
    await finished(page, "Legacy follow-up clean.");
    await assistantRequestsClean(page);
    await savedAssistantClean(page, "Legacy follow-up clean.");

    // One generated 1px PNG, never a real homework photo. Actual image-job path.
    await queue(page, `Image follow-up clean.\n${marker}`);
    await page.locator('.msc-chat-composer input[type="file"]').setInputFiles({ name: "synthetic.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5N8AAAAASUVORK5CYII=", "base64") });
    await page.locator(".msc-chat-composer textarea").fill("Synthetic image and 2 < 3.");
    await page.locator(".msc-chat-send:not(:disabled)").click();
    await finished(page, "Image follow-up clean.");
    await assistantRequestsClean(page);
    const imageRequest = await page.evaluate(() => (window as any).nodeEvaluationFixture.requests.at(-1));
    assert.ok(imageRequest.jobId && imageRequest.messages.some((message: any) => Array.isArray(message.content)
      && message.content.some((block: any) => block.type === "image")), "actual image submit path exercised");
    await savedAssistantClean(page, "Image follow-up clean.");
    await cleanRendered(page);

    const strictMarker = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck","stuckPoint":"Wrong sign","slipKind":"careless"}</node-evaluation>';
    await queue(page, `${strictMarker}\nStrict evaluation clean.`);
    await followup(page, "Bind the valid judgement to this student turn.");
    await finished(page, "Strict evaluation clean.");
    assert.equal(await page.locator(".msc-working-line [data-node-state=stuck]").count(), 1);
    const strictRecords = await savedAssistantClean(page, "Strict evaluation clean.");
    const strictSession = strictRecords.find(record => record.messages?.some((message: any) => String(message.displayText).includes("Strict evaluation clean.")));
    const strictStudent = strictSession.messages.find((message: any) => message.displayText === "Bind the valid judgement to this student turn.");
    const strictAssistant = strictSession.messages.find((message: any) => String(message.displayText).includes("Strict evaluation clean."));
    assert.equal(strictAssistant.evaluation?.targetMessageId, strictStudent.id, "strict evaluation must bind to the current student message");
    assert.deepEqual(await page.evaluate(() => (window as any).nodeEvaluationFixture.unmocked), []);
    assert.deepEqual(blockedExternal, [], "no external request should be attempted");
    assert.deepEqual(errors, [], JSON.stringify(errors));
    results.push({ width, theme, locale, streamed, geometry, checks: ["character stream", "completed malformed tag", "student and assistant comparison", "text request context", "stop partial save", doubleRetry ? "double retry click" : "single retry", "failed stream retry", "first-reply hidden Title fallback", "history reopen", "legacy raw history read cleanup", "legacy continuation context", "synthetic image follow-up", "valid evaluation current-student binding"] });
    await writeFile(`${output}/results.json`, JSON.stringify({ syntheticOnly: true, origin: NODE_EVALUATION_ORIGIN, results }, null, 2));
    await context.close();
  }
  console.log(JSON.stringify({ output, results }, null, 2));
} catch (error) {
  if (activePage && !activePage.isClosed()) {
    await activePage.screenshot({ path: `${output}/failure.png` });
    const state = await activePage.evaluate(() => ({ body: document.body.innerText,
      requests: (window as any).nodeEvaluationFixture.requests,
      remainingScenarios: (window as any).nodeEvaluationFixture.scenarios,
      deltas: (window as any).nodeEvaluationFixture.deltaCount,
      held: (window as any).nodeEvaluationFixture.held,
      leaks: (window as any).nodeEvaluationFixture.leaks,
      unmocked: (window as any).nodeEvaluationFixture.unmocked }));
    await writeFile(`${output}/failure-state.json`, JSON.stringify({ error: String(error), state }, null, 2));
  }
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
