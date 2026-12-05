// STUDYWAM_PLAYWRIGHT_PATH=/opt/codex/cua_node/lib/node_modules/playwright-core/index.mjs
// CHROME_PATH=/usr/bin/chromium node --experimental-strip-types scripts/verification/t5-web-search.ts
// This runs the real application with synthetic auth/API only, never a paid search or model.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createWebSearchAppServer, WEB_SEARCH_ORIGIN } from "../../test/browser/web-search-app-server.ts";
import type { WebSearchScenario } from "../../test/browser/web-search-app-bootstrap.ts";

const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const output = process.env.STUDYWAM_SCREENSHOTS || "docs/verification/t5";
const baselineOnly = process.env.STUDYWAM_BASELINE_ONLY === "1";
const recoveryOnly = process.env.STUDYWAM_RECOVERY_ONLY === "1";
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const sourceHashes: Record<string, string> = {};
for (const path of ["test/browser/web-search-app-server.ts", "test/browser/web-search-app-bootstrap.ts", "scripts/verification/t5-web-search.ts", "src/search/SearchToggle.tsx", "src/search/SearchSources.tsx", "src/search/searchPreference.ts", "src/search/search.css", "src/ai/studyApi.ts", "src/solve/useSolveSession.ts", "src/chat/useChatThread.ts", "src/explain/useExplainSession.ts"]) {
  try { sourceHashes[path] = createHash("sha256").update(await readFile(path)).digest("hex"); }
  catch (error) { if (!baselineOnly) throw error; }
}
await mkdir(output, { recursive: true });
const started = new Date().toISOString(), results: Record<string, unknown>[] = [];
const server = await createWebSearchAppServer();
let browser: any, activePage: any;

const allSources = (en: boolean) => [
  { title: en ? "Cambridge International: exam information" : "Cambridge International：考试资料", url: "https://www.cambridgeinternational.org/exam-administration/", site: "www.cambridgeinternational.org" },
  { title: en ? "AQA: official specifications" : "AQA：官方考纲", url: "https://www.aqa.org.uk/subjects", site: "www.aqa.org.uk" },
];
function scenario(en: boolean, extras: Partial<WebSearchScenario> = {}): WebSearchScenario {
  return { text: en ? "These are simulated official sources. Compare the exam board and syllabus version before relying on a date." : "这里使用的是模拟的官方来源。请先对照考试局和考纲版本，再确认适用的日期。", ...extras };
}
async function queue(page: any, next: WebSearchScenario) {
  await page.evaluate((value: WebSearchScenario) => (window as any).webSearchFixture.scenarios.push(value), next);
}
async function finished(page: any, expected: string) {
  await page.waitForFunction((text: string) => {
    const button = document.querySelector(".msc-chat-send"), label = button?.getAttribute("aria-label");
    return document.body.innerText.includes(text) && button && label !== "Stop" && label !== "停止"
      && !document.querySelector(".msc-line-item-pending");
  }, expected);
}
async function followup(page: any, text: string) {
  await page.locator(".msc-chat-composer textarea").fill(text);
  await page.locator(".msc-chat-send").click();
}
async function request(page: any) {
  return page.evaluate(() => (window as any).webSearchFixture.requests.at(-1));
}
async function rawHistory(page: any): Promise<any[]> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("study-wam-local", 3);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, read = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
      read.onsuccess = () => { db.close(); resolve(read.result); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
}
async function saved(page: any, expected: string, owner?: string) {
  await page.waitForFunction(({ text, owner }: { text: string; owner?: string }) => new Promise<boolean>((resolve, reject) => {
    const open = indexedDB.open("study-wam-local", 3);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, read = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
      read.onsuccess = () => { db.close(); resolve(read.result.some(s => (!owner || s.ownerId === owner) && s.messages?.some((m: any) => m.role === "assistant" && String(m.displayText).includes(text)))); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }), { text: expected, owner });
  return (await rawHistory(page)).find(s => (!owner || s.ownerId === owner) && s.messages?.some((m: any) => m.role === "assistant" && String(m.displayText).includes(expected)));
}
async function capture(page: any, filename: string) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
  await page.screenshot({ path: `${output}/${filename}.png` });
}
async function shell(page: any, width: number, theme: string) {
  const geometry = await page.evaluate(() => ({ width: document.documentElement.scrollWidth, viewport: innerWidth,
    theme: document.querySelector(".msc-app")?.getAttribute("data-theme"),
    sidebar: [...document.querySelectorAll(".msc-desktop-sidebar")].some(el => el.getClientRects().length > 0),
    mobileMenu: [...document.querySelectorAll(".msc-mobile-menu")].some(el => el.getClientRects().length > 0),
    composer: [...document.querySelectorAll(".msc-home-composer,.msc-chat-composer")].some(el => el.getClientRects().length > 0) }));
  assert.ok(geometry.width <= width + 1, JSON.stringify(geometry));
  assert.equal(geometry.theme, theme);
  assert.ok(geometry.composer, "complete app must retain the input area");
  assert.equal(width === 1280 ? geometry.sidebar : geometry.mobileMenu, true, "complete app must retain its real navigation");
  return geometry;
}
async function sourceLinks(page: any, expected: ReturnType<typeof allSources>) {
  const links = await page.locator(".msc-search-sources a").evaluateAll((items: HTMLAnchorElement[]) => items.map(a => ({ href: a.href, target: a.target, rel: a.rel, text: a.innerText })));
  assert.equal(links.length, expected.length);
  links.forEach((link: any, index: number) => {
    assert.equal(link.href, expected[index].url); assert.equal(link.target, "_blank");
    assert.ok(link.rel.includes("noopener") && link.rel.includes("noreferrer"));
    assert.ok(link.text.includes(expected[index].title));
  });
}
async function newContext(width: number, height: number, reduced = false) {
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block", reducedMotion: reduced ? "reduce" : "no-preference" });
  const page = await context.newPage(); activePage = page; page.setDefaultTimeout(20_000);
  const errors: string[] = [], external: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  page.on("console", (message: any) => { if (message.type() === "error") errors.push(message.text()); });
  await context.route("**/*", async (route: any) => {
    if (new URL(route.request().url()).origin === WEB_SEARCH_ORIGIN) await route.continue();
    else { external.push(route.request().url()); await route.abort(); }
  });
  return { context, page, errors, external };
}
async function noLeaks(page: any, errors: string[], external: string[]) {
  assert.deepEqual(errors, []); assert.deepEqual(external, []);
  const trace = await page.evaluate(() => ({ unmocked: (window as any).webSearchFixture.unmocked, external: (window as any).webSearchFixture.external }));
  assert.deepEqual(trace, { unmocked: [], external: [] });
  assert.doesNotMatch(await page.locator("body").innerText(), /searchSources|searchStatus|web_search|daily_limit|schemaVersion/);
}

try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"] });
  if (!recoveryOnly) for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) {
    const { context, page, errors, external } = await newContext(width, width === 390 ? 844 : 900);
    const key = `${width}-${theme}-${locale}`, en = locale === "en";
    const url = (path = "/", extra = "") => `${WEB_SEARCH_ORIGIN}${path}?theme=${theme}&locale=${locale}${extra}`;
    const checks: string[] = [];
    // Server capability absent: even a previously selected preference stays hidden and off.
    await context.addInitScript(() => localStorage.setItem("studywam-account-v1:web-search-local-a:web-search-mode-v1", "on"));
    await page.goto(url("/", "&search=off"));
    await page.locator(".msc-home-composer textarea").waitFor();
    assert.equal(await page.locator(".msc-search-toggle").count(), 0);
    await shell(page, width, theme); await capture(page, `default-hidden-${key}`);
    await queue(page, scenario(en));
    await page.locator(".msc-home-composer textarea").fill(en ? "Which information should I check before an exam?" : "考试之前需要核对哪些信息？");
    await page.locator(".msc-home-send").click();
    await finished(page, scenario(en).text);
    assert.equal(Object.hasOwn(await request(page), "webSearch"), false, "flag off keeps the original request shape");
    assert.equal(await page.locator(".msc-search-sources").count(), 0);
    checks.push("capability absent hides prior choice", "off request omits webSearch", "off response unchanged");
    if (!baselineOnly) {
      // Remove the old preference and enable only the local capability response.
      await page.evaluate(() => localStorage.removeItem("studywam-account-v1:web-search-local-a:web-search-mode-v1"));
      // addInitScript seeded only this context; later contexts use their actual persisted selection.
      await context.clearCookies();
      await page.goto(url("/", "&owner=web-search-local-b"));
      const toggle = page.getByRole("switch", { name: en ? "Web search" : "联网搜索" });
      await toggle.waitFor(); assert.equal(await toggle.getAttribute("aria-checked"), "false");
      const hit = await toggle.boundingBox(); assert.ok(hit && hit.width >= 46 && hit.height >= 46, "mobile and desktop switch retains a 46px target");
      await toggle.click(); assert.equal(await toggle.getAttribute("aria-checked"), "true");
      const preface = en ? "Let me check the official information first.\n" : "先核对一下官方资料。\n";
      const sources = allSources(en), first = scenario(en, { text: preface + scenario(en).text, preface, search: { sources }, holdSearch: true });
      await queue(page, first);
      await page.locator(".msc-home-composer textarea").fill(en ? "Where can I check the official exam information?" : "在哪里核对官方考试资料？");
      await page.locator(".msc-home-send").click();
      await page.waitForFunction(() => (window as any).webSearchFixture.held);
      const checking = en ? "Checking sources…" : "正在查资料…";
      await page.locator('.msc-search-sources [role="status"]').filter({ hasText: checking }).waitFor();
      assert.ok((await page.locator(".msc-line-item.is-open").innerText()).includes(preface.trim()), "preface must be visible before checking sources");
      assert.equal((await request(page)).webSearch, true);
      await shell(page, width, theme); await capture(page, `searching-${key}`);
      await page.evaluate(() => (window as any).webSearchFixture.release());
      await finished(page, scenario(en).text); await sourceLinks(page, sources);
      assert.equal(await page.locator('.msc-search-sources [role="status"]').count(), 0, "successful sources clear the post-preface search status");
      const record = await saved(page, first.text, "web-search-local-b"), assistant = record.messages.find((m: any) => m.role === "assistant" && String(m.displayText).includes(first.text));
      assert.equal(record.ownerId, "web-search-local-b");
      assert.deepEqual(assistant.searchSources, sources);
      assert.equal(record.messages.find((m: any) => m.role === "user").webSearch, true);
      assert.equal(assistant.searchStatus, undefined);
      assert.equal(JSON.stringify(assistant).includes("snippet"), false, "public persistence must exclude raw search snippets");
      const geometry = await shell(page, width, theme); await capture(page, `sources-${key}`);
      if (width === 390) {
        await page.locator(".msc-mobile-menu").click(); await page.locator(".msc-nav-drawer").waitFor();
        await page.keyboard.press("Escape"); await page.locator(".msc-nav-drawer").waitFor({ state: "detached" });
        checks.push("mobile navigation drawer usable");
      }
      await page.goto(url("/history", "&owner=web-search-local-b"));
      await page.locator(".msc-history-card-open").first().click(); await finished(page, scenario(en).text);
      await sourceLinks(page, sources);
      assert.equal(await page.evaluate(() => (window as any).webSearchFixture.requests.length), 0, "reload/history restore performs no model or search request");
      assert.equal(await page.getByRole("switch", { name: en ? "Web search" : "联网搜索" }).getAttribute("aria-checked"), "true");
      await capture(page, `restored-${key}`);
      const searchOff = scenario(en, { text: en ? "This turn used existing material only." : "这一轮只使用已有资料。" });
      await page.locator(".msc-search-toggle").click(); await queue(page, searchOff);
      await followup(page, en ? "Answer this follow-up using only existing material." : "这轮追问只用已有资料回答。");
      await finished(page, searchOff.text);
      assert.equal(Object.hasOwn(await request(page), "webSearch"), false);
      await sourceLinks(page, sources); // Earlier citations belong only to their original answer.
      const offSaved = await saved(page, searchOff.text);
      assert.equal(offSaved.messages.find((m: any) => m.role === "assistant" && String(m.displayText).includes(searchOff.text)).searchSources, undefined);
      checks.push("new selection defaults off", "46px switch", "checking sources visible after preface", "success clears checking status", "sources linked securely", "actual IDB metadata persists", "history reload zero requests", "preference survives reload", "later off turn preserves earlier citations");
      results.push({ key, geometry, checks });
    } else results.push({ key, checks });
    await noLeaks(page, errors, external); await context.close();
  }

  if (!baselineOnly) for (const config of [
    { width: 1280, height: 900, theme: "day", locale: "zh" },
    { width: 390, height: 844, theme: "night", locale: "en" },
  ]) {
    const { width, height, theme, locale } = config, en = locale === "en", key = `${width}-${theme}-${locale}`;
    const { context, page, errors, external } = await newContext(width, height);
    const url = (path = "/", owner = "web-search-local-a", extra = "") => `${WEB_SEARCH_ORIGIN}${path}?theme=${theme}&locale=${locale}&owner=${owner}${extra}`;
    await page.goto(url()); await page.locator(".msc-search-toggle").waitFor();
    await page.locator(".msc-search-toggle").click();
    const failure = scenario(en, { search: { status: "unavailable" } });
    await queue(page, failure); await page.locator(".msc-home-composer textarea").fill(en ? "Please check reliable information." : "请核对可靠的资料。");
    await page.locator(".msc-home-send").click(); await finished(page, failure.text);
    await page.getByText(en ? "Reliable sources are unavailable right now. The reply continued." : "暂时无法查阅可靠资料，已继续回答。", { exact: true }).waitFor();
    assert.equal(await page.locator(".msc-search-sources a").count(), 0);
    await capture(page, `search-failure-${key}`);
    const failedTurn = scenario(en, { text: en ? "Incomplete reply." : "未完成的回答。", search: { status: "unavailable" }, finish: "error" });
    await queue(page, failedTurn); await followup(page, en ? "Simulate an interrupted answer." : "模拟一次中断的回答。");
    await page.locator(".msc-ai-error button:not(:disabled)").waitFor();
    const initial = await request(page); assert.equal(initial.webSearch, true);
    await page.locator(".msc-search-toggle").click();
    assert.equal(await page.locator(".msc-search-toggle").getAttribute("aria-checked"), "false");
    await page.evaluate(async () => {
      const modulePath = "/src/search/searchPreference.ts", preference = await import(modulePath);
      preference.setSearchAvailability("web-search-local-a", false);
    });
    assert.equal(await page.locator(".msc-search-toggle").count(), 0, "revoked capability hides new-turn search controls");
    const retry = scenario(en, { text: en ? "Retry finished with the original search selection." : "重试沿用了发送时的搜索选择。", search: { sources: allSources(en) } });
    await queue(page, retry); await page.locator(".msc-ai-error button:not(:disabled)").click(); await finished(page, retry.text);
    const retried = await request(page); assert.equal(retried.webSearch, true);
    assert.equal(retried.requestKey, initial.requestKey, "retry must reuse its original request identity");
    const retryTurn = page.locator(".msc-line-item").filter({ hasText: retry.text });
    assert.equal(await retryTurn.locator('.msc-search-sources [role="status"]').count(), 0, "a successful retry clears the old attempt failure status");
    assert.equal(await retryTurn.locator(".msc-search-sources a").count(), 2);
    await capture(page, `retry-frozen-${key}`);
    await saved(page, retry.text);
    await page.evaluate(async () => {
      const modulePath = "/src/search/searchPreference.ts", preference = await import(modulePath);
      preference.setSearchAvailability("web-search-local-a", true); preference.setSearchChoice(true);
    });
    await page.locator('.msc-search-toggle[aria-checked="true"]').waitFor();
    await page.evaluate(() => (window as any).switchFixtureOwner("web-search-live-isolated"));
    await page.locator(".msc-home-composer textarea").waitFor();
    await page.locator('.msc-search-toggle[aria-checked="false"]').waitFor();
    assert.equal(await page.locator(".msc-search-sources").count(), 0, "live account switch clears the previous answer citations");
    assert.equal((await rawHistory(page)).filter(s => s.ownerId === "web-search-live-isolated").length, 0);
    await capture(page, `live-account-isolated-${key}`);
    await page.goto(url("/history", "web-search-isolated"));
    await page.waitForFunction(() => !!document.querySelector(".msc-app") && !document.querySelector('[data-entitlement-syncing="true"]'));
    assert.equal(await page.locator(".msc-history-card-open").count(), 0);
    await page.goto(url("/", "web-search-isolated")); await page.locator(".msc-search-toggle").waitFor();
    assert.equal(await page.locator(".msc-search-toggle").getAttribute("aria-checked"), "false");
    await capture(page, `account-isolated-${key}`);
    await page.goto(url("/", "web-search-free", "&plan=free")); await page.locator(".msc-home-composer textarea").waitFor();
    assert.equal(await page.locator(".msc-search-toggle").count(), 0);
    await page.goto(url("/explain", "web-search-explain")); await page.locator(".msc-app").waitFor();
    assert.equal(await page.locator(".msc-search-toggle").count(), 0, "explanation first turn must not offer search");
    await page.goto(url("/chat", "web-search-chat")); await page.locator(".msc-chat-composer textarea").waitFor();
    await page.locator(".msc-search-toggle").click();
    const chat = scenario(en, { text: en ? "Chat sources can be checked independently." : "聊天里的来源也可以独立核对。", search: { sources: allSources(en) } });
    await queue(page, chat); await followup(page, en ? "Check an official source for this chat." : "在这段聊天里核对官方来源。");
    await finished(page, chat.text); await sourceLinks(page, allSources(en)); assert.equal((await request(page)).webSearch, true);
    await saved(page, chat.text); await capture(page, `chat-sources-${key}`);
    // Image discovery is a separate stage. Freeze search at photo submission,
    // omit it from discovery itself, and restore that choice after selection.
    await page.goto(url("/", "web-search-photo")); await page.locator(".msc-search-toggle").waitFor();
    await page.locator(".msc-search-toggle").click();
    await page.locator('.msc-home-composer input[type="file"]').setInputFiles({ name: "synthetic-page.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfwoAAAAASUVORK5CYII=", "base64") });
    await page.locator(".msc-home-composer img").waitFor();
    const questions = [{ number: 1, label: "1", transcript: "Find x in 2x = 8.", imageIndexes: [1], hasFigure: false, transcriptComplete: true },
      { number: 2, label: "2", transcript: "Find y in 3y = 9.", imageIndexes: [1], hasFigure: false, transcriptComplete: true }];
    await queue(page, { text: `<题目列表>${JSON.stringify({ questions })}</题目列表>`, holdSearch: true });
    await page.locator(".msc-home-send").click(); await page.waitForFunction(() => (window as any).webSearchFixture.held);
    const extraction = await request(page); assert.equal(extraction.phase, "question_extraction"); assert.equal(Object.hasOwn(extraction, "webSearch"), false);
    await page.locator(".msc-search-toggle").click(); assert.equal(await page.locator(".msc-search-toggle").getAttribute("aria-checked"), "false");
    await page.evaluate(() => (window as any).webSearchFixture.release()); await page.locator(".msc-question-choice-panel").waitFor();
    await page.locator('.msc-question-choice-item input[type="checkbox"]').first().check();
    const photoReply = scenario(en, { text: en ? "The selected question kept the photo submission choice." : "选中的题目沿用了照片提交时的选择。", search: { sources: allSources(en) } });
    await queue(page, photoReply); await page.locator(".msc-question-choice-start").click(); await finished(page, photoReply.text);
    const selectedQuestion = await request(page); assert.equal(selectedQuestion.phase, undefined); assert.equal(selectedQuestion.webSearch, true);
    await sourceLinks(page, allSources(en)); await saved(page, photoReply.text); await capture(page, `photo-choice-frozen-${key}`);
    await noLeaks(page, errors, external);
    results.push({ key: `recovery-${key}`, checks: ["search failure continues answer", "interrupted answer retry", "retry freezes original search and request key after capability revocation", "successful retry clears its previous failure", "live account switch clears citations and selection", "account history and preference isolated", "free account hides search", "explanation first turn hides search", "chat search sources saved", "image discovery excludes search", "photo question selection freezes submission choice"] });
    await context.close();

    const reduced = await newContext(width, height, true), reducedUrl = url("/", "web-search-reduced");
    await reduced.page.goto(reducedUrl); await reduced.page.locator(".msc-search-toggle").waitFor(); await reduced.page.locator(".msc-search-toggle").click();
    const reducedReply = scenario(en, { search: { sources: allSources(en) }, holdSearch: true });
    await queue(reduced.page, reducedReply); await reduced.page.locator(".msc-home-composer textarea").fill(en ? "Check sources with reduced motion." : "减少动态效果下核对资料。");
    await reduced.page.locator(".msc-home-send").click(); await reduced.page.waitForFunction(() => (window as any).webSearchFixture.held);
    await reduced.page.getByText(en ? "Checking sources…" : "正在查资料…", { exact: true }).waitFor();
    const waitingMotion = await reduced.page.evaluate(() => document.getAnimations().filter(a => a.playState === "running").length);
    assert.equal(waitingMotion, 0, "reduced motion disables the searching wait animation");
    await reduced.page.evaluate(() => (window as any).webSearchFixture.release()); await finished(reduced.page, reducedReply.text);
    assert.equal(await reduced.page.locator(".msc-search-enter").count(), 0);
    assert.equal(await reduced.page.locator(".msc-search-sources").evaluate((el: HTMLElement) => getComputedStyle(el).animationName), "none");
    await shell(reduced.page, width, theme); await capture(reduced.page, `reduced-motion-${key}`);
    await noLeaks(reduced.page, reduced.errors, reduced.external);
    results.push({ key: `reduced-motion-${key}`, checks: ["search remains usable", "waiting has no running animations", "source entrance animation absent"] });
    await reduced.context.close();
  }
  await writeFile(`${output}/${baselineOnly ? "baseline-browser-results" : recoveryOnly ? "browser-recovery-results" : "browser-results"}.json`, JSON.stringify({ status: "passed", started, finished: new Date().toISOString(), revision,
    sourceHashes, chromium: browser.version(), source: "real complete app; synthetic account and SSE responses; no paid/production API calls", results }, null, 2) + "\n");
  console.log(JSON.stringify({ status: "passed", configurations: results.length, output, revision }));
} catch (error) {
  if (activePage && !activePage.isClosed()) {
    await activePage.screenshot({ path: `${output}/failure.png` }).catch(() => {});
    await writeFile(`${output}/failure.html`, await activePage.content()).catch(() => {});
  }
  await writeFile(`${output}/browser-failure.json`, JSON.stringify({ started, failed: new Date().toISOString(), revision, error: String(error), results }, null, 2) + "\n");
  throw error;
} finally { await browser?.close(); await server.close(); }
