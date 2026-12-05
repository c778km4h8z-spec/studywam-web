/** Independent cross-feature browser edges, on the same isolated full application. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createCombinedServer } from "./combined-server.ts";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "/opt/codex/runtimes/cua/lib/node_modules/playwright-core/index.mjs");
const COMBINED_ORIGIN="http://127.0.0.1:5221";
const output = process.env.STUDYWAM_COMBINED_EDGES_OUTPUT || "docs/verification/combined/browser-edges";
await mkdir(output, { recursive: true });
const snapshot = (name: string) => execFileSync(process.execPath, ["--experimental-strip-types", "scripts/verification/combined-source-snapshot.ts", `${output}/${name}.json`], { encoding: "utf8" });
snapshot("source-before");
const before = JSON.parse(await readFile(`${output}/source-before.json`, "utf8"));
const startedAt = new Date().toISOString(), results: any[] = [], screenshots: any[] = [];
let browser: any, server: any, active: any;
async function queue(page: any, value: any) { await page.evaluate((v: any) => (window as any).combinedFixture.scenarios.push(v), value); }
async function summary(page: any) { return page.evaluate(() => { const f = (window as any).combinedFixture; return { submits: f.submitCount, cancels: f.cancels, settlements: f.settlements, jobs: f.jobs, requests: f.requests, unmocked: f.unmocked, external: f.external }; }); }
async function finished(page: any, marker: string) { await page.waitForFunction((value: string) => [...document.querySelectorAll<HTMLElement>("[data-study-message-id]")].some(e => e.innerText.includes(value)) && !["Stop", "停止"].includes(document.querySelector(".msc-chat-send")?.getAttribute("aria-label") || ""), marker, { timeout: 30000 }); }
async function send(page: any, text: string) { await page.locator(".msc-chat-composer textarea").fill(text); await page.locator(".msc-chat-send").click(); }
async function select(page: any, body: any, text: string, mouse = false) {
  await body.scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
  const points = await body.evaluate((el: HTMLElement, value: { text: string; mouse: boolean }) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), nodes: Text[] = []; while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    const content = nodes.map(n => n.data).join(""), start = content.indexOf(value.text); if (start < 0) throw new Error("Missing text");
    let offset = 0, first: Text | undefined, last: Text | undefined, from = 0, to = 0;
    for (const n of nodes) { if (!first && start < offset + n.length) { first = n; from = start - offset; } if (first && start + value.text.length <= offset + n.length) { last = n; to = start + value.text.length - offset; break; } offset += n.length; }
    const range = document.createRange(); range.setStart(first!, from); range.setEnd(last!, to);
    if (!value.mouse) { const sel = getSelection()!; sel.removeAllRanges(); sel.addRange(range); document.dispatchEvent(new Event("selectionchange")); return null; }
    const beginning = document.createRange(), ending = document.createRange(); beginning.setStart(first!, from); beginning.setEnd(first!, from + 1); ending.setStart(last!, to - 1); ending.setEnd(last!, to);
    const a = beginning.getBoundingClientRect(), b = ending.getBoundingClientRect(); return { x1: a.left + .1, y1: a.top + a.height / 2, x2: b.right - .1, y2: b.top + b.height / 2 };
  }, { text, mouse });
  if (points) { await page.mouse.move(points.x1, points.y1); await page.mouse.down(); await page.mouse.move(points.x2, points.y2, { steps: 12 }); await page.mouse.up(); assert.equal(await page.evaluate(() => getSelection()?.toString()), text, "native mouse selection"); }
  await page.locator(".msc-reply-quote-selection-button").waitFor(); if(page.viewportSize().width===390)await page.locator(".msc-reply-quote-selection-button").tap();else await page.locator(".msc-reply-quote-selection-button").click(); await page.locator(".msc-reply-quote-preview").waitFor(); assert.equal(await page.locator(".msc-reply-quote-text").innerText(), text);
}
async function shot(page: any, name: string) {
  await page.evaluate(() => document.fonts.ready); const f = await summary(page); assert.deepEqual(f.external, []); assert.deepEqual(f.unmocked, []); assert.deepEqual(active.errors, []); assert.deepEqual(active.external, []);
  const rect = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: innerWidth })); assert.ok(rect.document <= rect.viewport + 1, `${name}: overflow ${JSON.stringify(rect)}`);
  const bytes = await page.screenshot({ path: `${output}/${name}.png` }); screenshots.push({ path: `${name}.png`, sha256: createHash("sha256").update(bytes).digest("hex") });
}
try {
  server = await createCombinedServer(5221); await server.listen(); browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-background-networking", "--disable-dev-shm-usage"] });
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, serviceWorkers: "block", reducedMotion: "reduce", hasTouch: width === 390 });
    const page = await context.newPage(), errors: string[] = [], external: string[] = []; page.setDefaultTimeout(45000); active = { page, context, errors, external, width };
    page.on("pageerror", (e: Error) => errors.push(e.message)); page.on("console", (m: any) => { if (m.type() === "error") errors.push(m.text()); });
    await context.route("**/*", async (route: any) => { if (new URL(route.request().url()).origin === COMBINED_ORIGIN) await route.continue(); else { external.push(route.request().url()); await route.abort(); } });
    await page.goto(`${COMBINED_ORIGIN}/chat?theme=night&locale=en`, { waitUntil: "domcontentloaded", timeout: 60000 }); await page.locator(".msc-chat-composer textarea").waitFor();
    await queue(page, { text: "EDGE: Compare the two forces. Describe their directions." }); await send(page, "Explain the comparison."); await finished(page, "EDGE:");
    const body = page.locator("[data-reply-quote-body]").filter({ hasText: "EDGE:" }), n = (await summary(page)).submits;
    await select(page, body, "two forces", width === 1280); assert.equal((await summary(page)).submits, n);
    const input = page.locator(".msc-chat-composer textarea"); await page.locator(".msc-reply-quote-remove").focus(); let tabs = 0; do { await page.keyboard.press("Tab"); tabs++; } while (tabs < 10 && !await input.evaluate((e: HTMLElement) => document.activeElement === e)); assert.ok(tabs < 10, "Tab reaches question input");
    const reduced = await page.evaluate(() => ({ matches: matchMedia("(prefers-reduced-motion: reduce)").matches, transitions: [...document.querySelectorAll<HTMLElement>(".msc-reply-quote-preview,.msc-motion-row")].map(e => ({ name: e.className, duration: getComputedStyle(e).transitionDuration, animation: getComputedStyle(e).animationName })) })); assert.equal(reduced.matches, true); await shot(page, `quote-reduced-keyboard-${width}-night-en`);
    await page.evaluate(() => { document.documentElement.style.zoom = "2"; }); await page.waitForTimeout(250); await shot(page, `quote-zoom200-${width}-night-en`); await page.evaluate(() => { document.documentElement.style.zoom = "1"; });
    await page.locator(".msc-reply-quote-remove").focus(); await page.keyboard.press("Enter"); await page.locator(".msc-reply-quote-preview").waitFor({ state: "detached" }); assert.equal((await summary(page)).submits, n);
    await select(page, body, "two forces"); await page.getByRole("button", { name: "New chat", exact: true }).click(); await page.locator(".msc-reply-quote-preview").waitFor({ state: "detached" }); assert.equal((await summary(page)).submits, n);
    await queue(page, { text: "NEW_SOURCE: The source belongs to this new conversation." }); await send(page, "Start a fresh question."); await finished(page, "NEW_SOURCE:"); const fresh = page.locator("[data-reply-quote-body]").filter({ hasText: "NEW_SOURCE:" }); await select(page, fresh, "new conversation"); const accountN = (await summary(page)).submits;
    await page.evaluate(() => { localStorage.setItem("studywam-account-v1:combined-owner-b:help-onboarding-v1", JSON.stringify({ version: 1, status: "skipped" })); (window as any).switchCombinedOwner("combined-owner-b"); }); await page.locator(".msc-reply-quote-preview").waitFor({ state: "detached" }); assert.equal((await summary(page)).submits, accountN); assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("studywam-account-v1:combined-owner-b:error-log") || "[]").length), 0);
    await page.evaluate(() => (window as any).switchCombinedOwner("combined-owner-a")); await page.waitForTimeout(150); assert.equal(await page.locator(".msc-reply-quote-preview").count(), 0); await shot(page, `account-isolation-${width}-night-en`);
    await queue(page, { text: "STOPPED_REPLY_MUST_NOT_APPEAR", delayMs: 5000 }); await send(page, "Please continue the original question."); await page.waitForFunction((n: number) => (window as any).combinedFixture.submitCount > n, accountN); await page.locator(".msc-chat-send").click(); if(await page.locator(".msc-confirm-dialog").count())await page.locator(".msc-confirm-dialog .msc-btn-primary").click(); await page.waitForFunction(() => (window as any).combinedFixture.cancels === 1); await page.waitForTimeout(600); assert.equal(await page.getByText("STOPPED_REPLY_MUST_NOT_APPEAR", { exact: true }).count(), 0); await shot(page, `explicit-stop-${width}-night-en`);
    const stopped = await summary(page);
    await page.getByRole("button", { name: "New chat", exact: true }).click(); const reloadBefore=(await summary(page)).submits;
    await queue(page,{text:`RELOAD_COMPLETE_${width}`,delayMs:1000,observerDisconnect:true});await send(page,"Recover this same task after refresh.");await page.waitForFunction((n:number)=>(window as any).combinedFixture.submitCount===n+1,reloadBefore);await page.reload({waitUntil:"domcontentloaded",timeout:60000});await finished(page,`RELOAD_COMPLETE_${width}`);const reloaded=await summary(page);assert.equal(reloaded.submits,reloadBefore+1);assert.equal(reloaded.cancels,1);await shot(page,`hard-reload-recovered-${width}-night-en`);
    results.push({ width, reduced, zoom: "200% CSS zoom of document; headless Chromium, not native OS/browser chrome", nativeMouse: width === 1280, nativeTouchContext: width === 390, tabReachesInput: tabs, cancelRemoveNoRequest: true, newChatClearsReference: true, accountSwitchNoReferenceOrDataLeak: true, explicitStopCancelsOnce: stopped.cancels,hardReloadNoResubmit:true,hardReloadCancelsUnchanged:reloaded.cancels, stoppedAnswerAbsent: true, errors, external }); await context.close(); active = null;
  }
  snapshot("source-after"); const after = JSON.parse(await readFile(`${output}/source-after.json`, "utf8")); assert.equal(after.inputHash, before.inputHash, "Final source changed during edge acceptance"); await writeFile(`${output}/browser-results.json`, JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), passed: true, head: before.head, inputHash: before.inputHash, sourceFiles: before.count, browser: browser.version(), fixture: "same fake account/provider/search/queue/cloud API as full matrix; all remote network blocked", results, screenshots }, null, 2));
} catch (error) { if (active) { const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-"); await active.page.screenshot({ path: `${output}/failure-${stamp}.png` }).catch(() => {}); await writeFile(`${output}/failure-${stamp}.json`, JSON.stringify({ error: String(error), stack: (error as Error).stack, width: active.width, errors: active.errors, external: active.external, fixture: await summary(active.page).catch(() => null), body: await active.page.locator("body").innerText().catch(() => ""), sourceHashBefore: before.inputHash, completed: results }, null, 2)); } throw error; }
finally { await browser?.close(); await server?.close(); }
