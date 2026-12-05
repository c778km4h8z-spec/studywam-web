/** Complete application, real memory service + synthetic provider/Queue. No external requests. */
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "/opt/codex/cua_node/lib/node_modules/playwright-core/index.mjs");
const output = process.env.STUDYWAM_TEAMMATES_OUTPUT || "/tmp/studywam-teammates-browser-final";
await mkdir(output, { recursive: true });
// Guard only files currently tracked and present. A historical diff includes paths removed by H7.
const paths = execFileSync("git", ["ls-files", "--cached", "-z", "--", "src", "shared", "cloudflare", "package.json", "package-lock.json"], { encoding: "utf8" })
  .split("\0").filter(path => path && existsSync(path) && !path.endsWith(".png"));
const sourceHashes: Record<string, string> = {};
for (const path of paths) sourceHashes[path] = createHash("sha256").update(await readFile(path)).digest("hex");
const fixture = await createTeammatesAppServer(); await fixture.server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
const results: Record<string, unknown>[] = []; let active: any;
const backend = async (name: string, body?: unknown) => { const r = await fetch(`${TEAMMATES_ORIGIN}/__background/${name}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }); assert.ok(r.ok); return r.json() as Promise<any>; };
async function waitForBackend(predicate: (state: any) => boolean) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (predicate(await backend("state"))) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Backend condition did not become true");
}

async function history(page: any): Promise<any[]> { return page.evaluate(() => new Promise<any[]>((resolve, reject) => { const request = indexedDB.open("study-wam-local", 3); request.onerror = () => reject(request.error); request.onsuccess = () => { const db = request.result, all = db.transaction("study-sessions").objectStore("study-sessions").getAll(); all.onsuccess = () => { db.close(); resolve(all.result); }; all.onerror = () => reject(all.error); }; })); }
async function openGroup(page: any) {
  const row = page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "Study group" }) }).first();
  await row.click(); await page.locator(".msc-teammates-sheet.is-page").waitFor();
}
async function done(page: any, text: string) { await page.waitForFunction((expected: string) => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes(expected)) && !!document.querySelector(".msc-teammates-sheet form") && !document.querySelector(".msc-teammates-live"), text); }
async function toList(page: any) {
  const back = page.locator(".msc-mates-pane > .msc-mates-back:visible, .msc-mates-chat-head > .msc-mates-back:visible");
  if (await back.count()) await back.first().click();
  else if (await page.locator(".msc-mobile-menu:visible").count()) { await page.locator(".msc-mobile-menu").click(); await page.locator(".msc-nav-drawer .msc-sidebar-item", { hasText: "主页" }).first().click(); await page.waitForTimeout(400); }
}
async function openTeacherOnPhone(page: any, width: number) {
  await page.locator(".msc-mates-page").waitFor({ timeout: 60_000 });
  if (width === 390 && await page.locator('.msc-mates-page[data-view="list"]').count()) {
    await page.locator(".msc-home-teacher-row .msc-mates-row").click();
  }
}
// Teammates come from the roster (none by default): add three and make a group on Home.
const ID: Record<"lin" | "qiao" | "an", string> = { lin: "", qiao: "", an: "" };
async function seedRoster(page: any, theme: string, locale: string, width: number) {
  await page.goto(`${TEAMMATES_ORIGIN}/?theme=${theme}&locale=${locale}`); await page.locator(".msc-mates-page").waitFor({ timeout: 60_000 });
  for (const name of ["小林", "小乔", "小安"]) {
    await toList(page); await page.locator(".msc-mates-new-mate").click();
    await page.locator("#mate-new-name").fill(name); await page.locator(".msc-mates-add-form button[type=submit]").click();
    await page.locator(".msc-mates-pill strong", { hasText: name }).waitFor();
  }
  const members = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.endsWith(":teammates-roster-v1"))!)!).members);
  [ID.lin, ID.qiao, ID.an] = members.map((member: { id: string }) => member.id);
  await toList(page); await page.locator(".msc-mates-new-group").click();
  await page.locator("#mate-group-name").fill("Study group");
  for (const name of ["小林", "小乔", "小安"]) await page.locator(".msc-mates-group-members .msc-mates-check", { hasText: name }).locator("input").check();
  await page.locator(".msc-mates-group-form button[type=submit]").click();
  await page.locator(".msc-mates-pill strong", { hasText: "Study group" }).waitFor();
  await page.goto(`${TEAMMATES_ORIGIN}/?theme=${theme}&locale=${locale}`); await page.locator(".msc-app").waitFor({ timeout: 60_000 });
  await openTeacherOnPhone(page, width);
}
async function send(page: any, question: string, target = "lin") {
  // One teammate is addressed with @name (the target row is gone); "all" sends the message as is.
  const names: Record<string, string> = { lin: "小林", qiao: "小乔", an: "小安" };
  await page.locator("#teammate-input").fill(target === "all" ? question : `@${names[target]} ${question}`); await page.locator(".msc-teammates-sheet button[type=submit]").click(); }
async function reopen(page: any, width: number, theme: string, locale: string) {
  await page.goto(`${TEAMMATES_ORIGIN}/?theme=${theme}&locale=${locale}`);
  await page.locator(".msc-app").waitFor({ timeout: 60_000 });
  await openTeacherOnPhone(page, width); await toList(page);
  await openGroup(page);
}
try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["en", "zh"]) {
    const key = `${width}-${theme}-${locale}`; await backend("reset", {});
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    const page = active = await context.newPage(); page.setDefaultTimeout(45_000); const errors: string[] = [], external: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await context.route("**/*", async (route: any) => { const url = route.request().url(); if (url.startsWith(TEAMMATES_ORIGIN) || /^(data|blob):/.test(url)) await route.continue(); else { external.push(url); await route.abort(); } });
    await page.goto(`${TEAMMATES_ORIGIN}/?theme=${theme}&locale=${locale}`); await page.locator(".msc-app").waitFor({ timeout: 60_000 });
    await page.locator(".msc-home-page").waitFor();
    await openTeacherOnPhone(page, width);
    await page.locator(".msc-home-composer textarea").waitFor();
    assert.equal(await page.locator(".msc-teammates-welcome").count(), 0, "The landing page has no teammate promo card");
    assert.equal((await backend("state")).providerCalls, 0, "AI presence never admits a background task");
    await seedRoster(page, theme, locale, width); await page.locator(".msc-home-composer textarea").waitFor();
    await backend("scenario", { text: "Compare the two givens. What remains?" });
    await page.locator(".msc-home-composer textarea").fill("Solve x + 2 = 5."); await page.locator(".msc-home-send").click();
    await page.waitForFunction(() => document.body.innerText.includes("What remains?") && !document.querySelector(".msc-line-item-pending"));
    await toList(page); await openGroup(page);
    for (const id of ["Lin", "Qiao", "An"]) await backend("scenario", { text: `${id} is an AI classmate. ${id} contributed one small step.` });
    await send(page, "I prefer one small example before formulas.", "all"); await done(page, "An contributed one small step.");
    let state = await backend("state"); const jobs = state.jobs.filter((j: any) => j.body.teammate);
    assert.deepEqual(jobs.map((j: any) => j.body.teammate.id), [ID.lin, ID.qiao, ID.an]); assert.equal(state.providerCalls, 4);
    const room = (await history(page)).find(s => s.title === "Study group" && s.teammates)?.teammates;
    assert.equal(room.messages.length, 4); assert.equal(room.messages.filter((m: any) => m.role === "user").length, 1); assert.equal(room.calls, 3);
    // MEMORY_TEACHER_PLAN D3 allows classmates to search learning memory read-only. The wire omits true.
    for (const job of jobs) { const input = JSON.parse(job.body.messages[0].content); assert.equal(input.originalProblem, ""); assert.equal(job.body.memoryTools, undefined); }
    // H7 removed the lesson's teammate channel. Quoting still works within the group chat itself.
    if (key === "1280-day-en") {
      await page.locator("[data-reply-quote-body]").filter({ hasText: "Lin contributed one small step." }).first().evaluate((body: HTMLElement) => {
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); let node: Node | null;
        while ((node = walker.nextNode())) { if (node.textContent?.includes("Lin contributed one small step.")) { const range = document.createRange(), start = node.textContent.indexOf("Lin contributed one small step."); range.setStart(node, start); range.setEnd(node, start + "Lin contributed one small step.".length); const selection = document.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event("selectionchange")); break; } }
      });
      await page.locator(".msc-reply-quote-selection-button").click();
      assert.match(await page.locator(".msc-teammates-quote-preview").innerText(), /Lin contributed one small step/);
    }
    await backend("scenario", { text: "Only Qiao responds to this direct mention." });
    await send(page, "@小乔，please check this step.", "all"); await done(page, "Only Qiao responds");
    state = await backend("state"); assert.equal(state.jobs.at(-1).body.teammate.id, ID.qiao); assert.equal(state.providerCalls, 5);
    if (key === "1280-day-en") assert.equal(JSON.parse(state.jobs.at(-1).body.messages[0].content).quote.text, "Lin contributed one small step.");
    const geometry = await page.evaluate(() => { const rect = document.querySelector(".msc-teammates-sheet")!.getBoundingClientRect(); return { width: innerWidth, documentWidth: document.documentElement.scrollWidth, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, height: innerHeight, theme: document.querySelector(".msc-app")!.getAttribute("data-theme") }; });
    assert.ok(geometry.documentWidth <= width + 1 && geometry.left >= 0 && geometry.right <= width + 1 && geometry.top >= 0 && geometry.bottom <= geometry.height); assert.equal(geometry.theme, theme);
    // H7: the teacher and the group are separate Home panes; switching preserves the lesson.
    assert.equal(await page.locator(".msc-chat-composer").isVisible(), false, "The lesson composer is hidden while the group is open");
    assert.ok(geometry.bottom - geometry.top >= geometry.height * 0.5, "The group chat fills the main column");
    await toList(page); await page.locator(".msc-home-teacher-row .msc-mates-row").click();
    assert.equal(await page.locator(".msc-chat-composer").isVisible(), true); assert.equal(await page.locator(".msc-teammates-sheet").isVisible(), false);
    await toList(page); await openGroup(page);
    await page.screenshot({ path: `${output}/${key}.png` });
    if (key === "1280-day-en" || key === "390-night-zh") {
      await page.locator(".msc-teammates-more").click(); await page.locator(".msc-teammates-memory summary").click(); await page.locator(".msc-teammates-remember").first().click();
      await page.locator("#teammate-memory-words").fill("I prefer one small example before formulas.");
      await page.locator(".msc-teammates-memory-form .msc-btn-secondary").click();
      await page.waitForFunction((language: string) => document.querySelector(".msc-teammates-memory")?.textContent?.includes(language === "en" ? "Added to your manageable learning memories" : "已加入可管理的学习记忆"), locale);
      await page.locator(".msc-teammates-memory a").click();
      // Memory blocks initially show summaries only; open the saved memory before inspecting its row.
      const memoryBlock = page.locator(".msc-memory-block-head", { hasText: "I prefer one small example before formulas." });
      await memoryBlock.waitFor();
      if (await memoryBlock.getAttribute("aria-expanded") !== "true") await memoryBlock.click();
      await page.locator(".msc-memory-row").waitFor();
      await page.locator(".msc-memory-evidence summary").click(); assert.match(await page.locator(".msc-memory-evidence blockquote").innerText(), /one small example/);
      await page.locator(".msc-memory-row button[aria-haspopup=menu]").click(); await page.getByRole("menuitem", { name: locale === "en" ? "Edit" : "编辑", exact: true }).click();
      await page.locator(".msc-memory-row textarea").fill("I prefer a short visual example first."); await page.locator(".msc-memory-row button[type=submit]").click();
      await page.waitForFunction(() => document.querySelector(".msc-memory-content")?.textContent === "I prefer a short visual example first.");
      await page.locator(".msc-memory-evidence summary").click(); assert.match(await page.locator(".msc-memory-evidence blockquote").innerText(), /one small example/);
      await page.screenshot({ path: `${output}/${key}-memory-evidence.png` });
      await page.locator(".msc-memory-row button[aria-haspopup=menu]").click(); await page.getByRole("menuitem", { name: locale === "en" ? "Delete" : "删除", exact: true }).click(); await page.locator(".msc-memory-row").waitFor({ state: "detached" });
      await reopen(page, width, theme, locale);
      assert.equal((await backend("state")).providerCalls, 5, "Memory management and reopen never generate model calls");
      // Leaving an all-member round admits only the in-flight contribution.
      await backend("scenario", { text: "The original pending task finishes after leaving.", holdAfter: 0 });
      await send(page, "Help me continue after a break.", "all");
      await waitForBackend(state => state.jobs.some((j: any) => j.held && j.body.teammate));
      const pending = (await backend("state")).jobs.at(-1); await page.goto(`${TEAMMATES_ORIGIN}/notebooks?theme=${theme}&locale=${locale}`); await page.locator(".msc-app").waitFor({ timeout: 60_000 });
      await backend("release", { jobId: pending.jobId }); await reopen(page, width, theme, locale);
      await page.getByRole("button", { name: locale === "en" ? "Keep waiting" : "继续等待", exact: true }).click(); await done(page, "original pending task finishes");
      assert.equal((await backend("state")).providerCalls, 6, "Resume does not run unstarted classmates");
      await backend("scenario", { text: "This late cancelled contribution must never be added.", holdAfter: 0 });
      await send(page, "Stop this round before it finishes.");
      await waitForBackend(state => state.jobs.some((j: any) => j.held && j.text.includes("late cancelled")));
      await page.getByRole("button", { name: locale === "en" ? "Stop this round" : "停止本轮", exact: true }).click(); await page.locator(".msc-teammates-sheet form").waitFor();
      await backend("release", {}); assert.doesNotMatch(await page.locator(".msc-teammates-log").innerText(), /late cancelled/);
      page.once("dialog", (dialog: any) => dialog.accept()); if (await page.locator(".msc-teammates-more").getAttribute("aria-expanded") !== "true") await page.locator(".msc-teammates-more").click(); await page.getByRole("button", { name: locale === "en" ? "New conversation" : "新对话", exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll(".msc-teammates-message").length === 0);
      assert.ok((await history(page)).find(s => s.problem === "Solve x + 2 = 5.")?.messages.length, "Resetting the group retains the teacher lesson");
    }
    if (key === "390-day-en") {
      const longReply = "Check this expression: $" + "x_1+".repeat(140) + "x_n$. " + "reference".repeat(120);
      await backend("scenario", { text: longReply }); await send(page, "Check how this long expression wraps."); await done(page, "Check this expression");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      assert.equal(await page.locator(".msc-line-margin").count(), 0, "The teaching timeline is not rendered behind the teammates chat");
      await page.screenshot({ path: `${output}/${key}-long-math.png` });
    }
    assert.deepEqual(errors, []); assert.deepEqual(external, []);
    results.push({ key, passed: true, geometry, scenarios: key === "1280-day-en" || key === "390-night-zh" ? [...(key === "1280-day-en" ? ["source quotation"] : []), "three serial classmates", "Chinese mention", "memory add/view/correct/delete", "leave/resume without extra rounds", "cancel and delete"] : ["three serial classmates", "Chinese mention", "bounded layout"] });
    console.log(JSON.stringify(results.at(-1))); await context.close();
  }
  for (const [path, hash] of Object.entries(sourceHashes)) assert.equal(createHash("sha256").update(await readFile(path)).digest("hex"), hash, `Source changed during acceptance: ${path}`);
  await writeFile(`${output}/results.json`, JSON.stringify({ scope: "Complete application; real memory API/service; synthetic Queue/provider and identity; no production or real device", sourceHashes, results }, null, 2));
} catch (error) { if (active && !active.isClosed()) { await active.screenshot({ path: `${output}/failure.png` }); await writeFile(`${output}/failure.txt`, String(error) + "\n" + await active.locator("body").innerText()); await writeFile(`${output}/failure-state.json`, JSON.stringify({ history: await history(active), backend: await backend("state") }, null, 2)); } throw error; }
finally { await browser.close(); await fixture.close(); }
