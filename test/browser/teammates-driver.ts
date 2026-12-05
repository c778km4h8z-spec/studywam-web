/** Full application acceptance: synthetic identity + Queue/provider, no paid calls. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "/opt/codex/cua_node/lib/node_modules/playwright-core/index.mjs");
const output = process.env.STUDYWAM_TEAMMATES_OUTPUT || "/tmp/studywam-teammates-browser-stage1";
await mkdir(output, { recursive: true });
const fixture = await createTeammatesAppServer(); await fixture.server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
const results: unknown[] = []; let active: any;
const backend = async (name: string, body?: unknown) => {
  const r = await fetch(`${TEAMMATES_ORIGIN}/__background/${name}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  assert.ok(r.ok); return r.json() as Promise<any>;
};
async function saved(page: any): Promise<any[]> {
  return page.evaluate(() => new Promise<any[]>((resolve, reject) => { const request = indexedDB.open("study-wam-local", 3);
    request.onsuccess = () => { const db = request.result, all = db.transaction("study-sessions").objectStore("study-sessions").getAll(); all.onsuccess = () => { db.close(); resolve(all.result); }; all.onerror = () => reject(all.error); }; request.onerror = () => reject(request.error);
  }));
}
try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    await backend("reset", {});
    const errors: string[] = [], external: string[] = [];
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
    const page = active = await context.newPage(); page.setDefaultTimeout(30_000);
    page.on("pageerror", (e: Error) => errors.push(e.message));
    await context.route("**/*", async (route: any) => { const u = route.request().url(); if (u.startsWith(TEAMMATES_ORIGIN) || /^(blob|data):/.test(u)) await route.continue(); else { external.push(u); await route.abort(); } });
    // One teammate on the roster (none by default), added on the teammates page.
    await page.goto(`${TEAMMATES_ORIGIN}/teammates?theme=${theme}`); await page.locator(".msc-mates-page").waitFor({ timeout: 60_000 });
    if (!await page.locator("#mate-new-name").isVisible()) await page.locator(".msc-mates-new-mate").click();
    await page.locator("#mate-new-name").fill("Lin"); await page.locator(".msc-mates-add-form button[type=submit]").click();
    await page.locator(".msc-mates-pill strong", { hasText: "Lin" }).waitFor();
    const linId: string = await page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.endsWith(":teammates-roster-v1"))!)!).members[0].id);
    await page.goto(`${TEAMMATES_ORIGIN}/?theme=${theme}`); await page.locator(".msc-app").waitFor();
    await page.locator(width === 1280 ? ".msc-desktop-sidebar" : ".msc-mobile-menu").waitFor();
    await backend("scenario", { text: "First isolate x by subtracting 2. What remains?" });
    await page.locator(".msc-home-composer textarea").fill("Solve x + 2 = 5."); await page.locator(".msc-home-send").click();
    await page.waitForFunction(() => document.body.innerText.includes("What remains?") && !document.querySelector(".msc-line-item-pending"));
    await page.locator("#solve-channel-teammates").click(); await page.locator("#teammate-input").waitFor();
    const finalReply = "I am Lin, an AI classmate. Try subtracting the same amount from both sides.";
    const probePreview = width === 1280 && theme === "day";
    const reply = probePreview ? '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck","stuckPoint":"private marker"}</node-evaluation>' + finalReply : finalReply;
    await backend("scenario", { text: reply, ...(probePreview ? { holdAfter: reply.indexOf("same amount") } : {}) });
    await page.locator("#teammate-input").fill("I can start with one small step. Help me check it.");
    await page.locator(".msc-teammates-sheet button[type=submit]").click();
    if (probePreview) {
      await page.waitForFunction(() => document.querySelector(".msc-teammates-preview")?.textContent?.includes("Try subtracting"));
      assert.doesNotMatch(await page.locator(".msc-teammates-preview").innerText(), /node-evaluation|schemaVersion|private marker/);
      const pendingRoom = (await saved(page)).find(s => s.teammates && !String(s.localId || s.id).includes("mates-"))?.teammates;
      assert.ok(pendingRoom.pending); assert.equal(pendingRoom.messages.filter((m: any) => m.role === "assistant").length, 0);
      await page.screenshot({ path: `${output}/${width}-${theme}-preview.png` });
      await backend("release", {});
    }
    await page.waitForFunction(() => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes("Try subtracting")));
    const rows = await saved(page); const room = rows.find(s => s.teammates && !String(s.localId || s.id).includes("mates-"))?.teammates;
    assert.equal(room.messages.length, 2); assert.equal(room.calls, 1); assert.equal(room.pending, undefined);
    const state = await backend("state"); const job = state.jobs.find((j: any) => j.body.teammate);
    assert.equal(job.body.teammate.id, linId); assert.equal(job.body.memoryTools, false); assert.equal(job.body.durable, true);
    assert.match(job.body.messages[0].content, /Solve x \+ 2 = 5/); assert.match(job.body.messages[0].content, /isolate x/);
    const geometry = await page.evaluate(() => {
      const sheet = document.querySelector(".msc-teammates-sheet")!.getBoundingClientRect();
      return { screen: innerWidth, document: document.documentElement.scrollWidth, left: sheet.left, right: sheet.right, top: sheet.top, bottom: sheet.bottom, height: innerHeight, theme: document.querySelector(".msc-app")!.getAttribute("data-theme") };
    });
    assert.ok(geometry.document <= width + 1); assert.ok(geometry.left >= 0 && geometry.right <= width + 1); assert.ok(geometry.top >= 0 && geometry.bottom <= geometry.height); assert.equal(geometry.theme, theme);
    await page.screenshot({ path: `${output}/${width}-${theme}.png` });
    // A page reload retains the sidecar. It must never be recovered as a main chat.
    await page.reload(); await page.locator(".msc-app").waitFor();
    // Existing app restores the last study session through its recent-history entry.
    const persisted = (await saved(page)).find(s => s.teammates && !String(s.localId || s.id).includes("mates-"));
    assert.equal(persisted.teammates.messages.length, 2); assert.equal((await backend("state")).providerCalls, 2);
    assert.deepEqual(errors, []); assert.deepEqual(external, []);
    results.push({ width, theme, passed: true, geometry, providerCalls: state.providerCalls, messages: room.messages.length });
    console.log(JSON.stringify(results.at(-1))); await context.close();
  }
  await writeFile(`${output}/results.json`, JSON.stringify({ scope: "Complete AppShell with offline synthetic provider/Queue, no production", results }, null, 2));
} catch (error) { if (active && !active.isClosed()) { await active.screenshot({ path: `${output}/failure.png` }); await writeFile(`${output}/failure.txt`, String(error) + "\n" + await active.locator("body").innerText()); } throw error; }
finally { await browser.close(); await fixture.close(); }
