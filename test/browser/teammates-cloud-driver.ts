/** Teammates cloud: two browser contexts are two devices of one account against the real conversation handler (real SQL).
 * Pro syncs roster, messages and pictures; Plus syncs text only; free stays on the device. No external requests. */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "/opt/codex/cua_node/lib/node_modules/playwright-core/index.mjs");
const output = process.env.STUDYWAM_TEAMMATES_OUTPUT || "/tmp/studywam-teammates-cloud";
await mkdir(output, { recursive: true });
const fixture = await createTeammatesAppServer(); await fixture.server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
const backend = async (name: string, body?: unknown) => { const r = await fetch(`${TEAMMATES_ORIGIN}/__background/${name}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }); assert.ok(r.ok, name); return r.json() as Promise<any>; };
const PNG = await readFile(new URL("../../public/favicon-32.png", import.meta.url));
const results: Record<string, unknown>[] = []; let active: any;
const until = async (check: () => Promise<boolean>, label: string, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!(await check())) { if (Date.now() > end) throw new Error(`Timed out: ${label}`); await new Promise(resolve => setTimeout(resolve, 400)); }
};
const rows = async () => (await backend("cloud-rows")) as { conversation_id: string; image_mode: string }[];

async function openDevice(plan: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  const page = active = await context.newPage(); page.setDefaultTimeout(45_000); const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  page.on("console", (message: any) => { if (message.type() === "warning" && message.text().includes("teammates sync")) console.log("[console]", message.text()); });
  await context.route("**/*", async (route: any) => { const url = route.request().url(); if (url.startsWith(TEAMMATES_ORIGIN) || /^(data|blob):/.test(url)) await route.continue(); else await route.abort(); });
  await page.goto(`${TEAMMATES_ORIGIN}/?locale=en&cloud=${plan}`); await page.locator(".msc-home-page").waitFor({ timeout: 90_000 });
  // Draft preupload is outside this synthetic server. Its documented 405 fallback keeps inline bytes
  // in the teammate message, where the real conversation handler still tests plan-specific cloud sync.
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.origin);
      if (url.pathname === "/api/conversations" && url.searchParams.has("draftImage") && init?.method === "PUT")
        return Promise.resolve(new Response(null, { status: 405 }));
      return original(input, init);
    };
  });
  return { context, page, errors };
}
async function send(page: any, text: string, reply: string) {
  await backend("scenario", { text: reply });
  await page.locator("#teammate-input").fill(text);
  await page.locator(".msc-teammates-composer button[type=submit]").click();
  await page.waitForFunction((expected: string) => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes(expected)) && !!document.querySelector(".msc-teammates-composer"), reply);
}
const openMia = async (page: any) => {
  const back = page.locator(".msc-mates-back:visible").first();
  if (await back.isVisible()) await back.click();
  await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "Mia" }) }).click();
};

try {
  for (const plan of ["pro", "plus", "free"] as const) {
    await backend("reset", {}); await backend("cloud-reset", {});
    await backend("cloud-plan", { writable: plan !== "free", images: plan === "pro" });
    const a = await openDevice(plan);
    await a.page.locator(".msc-mates-new-mate").click();
    await a.page.locator("#mate-new-name").fill("Mia"); await a.page.locator(".msc-mates-add-form button[type=submit]").click();
    await a.page.locator(".msc-mates-pill strong", { hasText: "Mia" }).waitFor();
    await a.page.locator(".msc-teammates-image input[type=file]").setInputFiles({ name: "cell.png", mimeType: "image/png", buffer: PNG });
    await a.page.locator(".msc-teammates-attachments img").first().waitFor();
    await a.page.locator(".msc-teammates-attachments .msc-study-image-status.is-inline").waitFor();
    await send(a.page, "Look at this cell", "Oh, a cell! Which part is the membrane?");

    if (plan === "free") {
      await new Promise(resolve => setTimeout(resolve, 6000));
      assert.deepEqual((await rows()).filter(row => row.conversation_id.startsWith("tm:")), [], "Free accounts keep teammate chats on the device");
      const b = await openDevice(plan);
      assert.equal(await b.page.locator(".msc-mates-row", { has: b.page.locator("strong", { hasText: "Mia" }) }).count(), 0);
      assert.deepEqual([...a.errors, ...b.errors], []);
      results.push({ plan, passed: true }); console.log(JSON.stringify(results.at(-1)));
      await a.context.close(); await b.context.close(); continue;
    }
    await until(async () => (await rows()).filter(row => row.conversation_id.startsWith("tm:")).length >= 3, "device A uploads roster, head and segment");
    const segments = (await rows()).filter(row => /^tm:mates-[0-9a-f]+:0$/.test(row.conversation_id));
    assert.ok(segments.length >= 1, "A segment with the private chat");
    if (plan === "pro") await until(async () => (await rows()).some(row => /^tm:mates-[0-9a-f]+:0$/.test(row.conversation_id) && row.image_mode === "full"), "pictures referenced on Pro");
    else assert.ok(segments.every(row => row.image_mode === "text"), "Plus stores text only");

    // Device B: the roster arrives, then the conversation; Pro brings the picture along.
    const b = await openDevice(plan);
    await until(async () => (await b.page.locator(".msc-mates-row", { has: b.page.locator("strong", { hasText: "Mia" }) }).count()) === 1, "roster on device B");
    await openMia(b.page);
    await b.page.waitForFunction(() => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes("Which part is the membrane?")));
    assert.match(await b.page.locator(".msc-teammates-message.is-user").first().innerText(), /Look at this cell/);
    if (plan === "pro") await b.page.locator(".msc-teammates-message.is-user img").first().waitFor();
    else assert.equal(await b.page.locator(".msc-teammates-message.is-user img").count(), 0, "Plus does not carry pictures to another device");
    await b.page.screenshot({ path: `${output}/${plan}-device-b.png` });

    // B replies; A, with the chat open, sees it after its next round.
    await send(b.page, "The outer layer?", "Yes, I think the outer layer is it!");
    await until(async () => {
      await a.page.evaluate(() => window.dispatchEvent(new Event("focus")));
      return a.page.evaluate(() => [...document.querySelectorAll(".msc-teammates-message")].some(e => e.textContent?.includes("I think the outer layer is it")));
    }, "device A receives device B's messages", 45_000);
    await a.page.screenshot({ path: `${output}/${plan}-device-a.png` });
    assert.deepEqual([...a.errors, ...b.errors], []);
    results.push({ plan, passed: true }); console.log(JSON.stringify(results.at(-1)));
    await a.context.close(); await b.context.close();
  }
  await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
} catch (error) { console.log(JSON.stringify(await rows().catch(() => null))); if (active && !active.isClosed()) { await active.screenshot({ path: `${output}/failure.png` }); await writeFile(`${output}/failure.txt`, String(error) + "\n" + await active.locator("body").innerText()); } throw error; }
finally { await browser.close(); await fixture.close(); }
