/** D3: real group/private pages, opt-in synthetic roster and browser-run replies. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = process.env.STUDYWAM_PLAYWRIGHT_PATH
  ? await import(process.env.STUDYWAM_PLAYWRIGHT_PATH)
  : createRequire(import.meta.url)("playwright");
const base = process.env.SMOOTH_BASE || "http://127.0.0.1:5291";
const browser = await chromium.launch();
const rows: unknown[] = [];
try {
  for (const name of ["D3 Mate", "D3 Group"]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    // Fail closed: even resources cannot escape the local fixture.
    await page.route("**/*", (route: any) => new URL(route.request().url()).origin === new URL(base).origin
      ? route.continue() : route.abort());
    await page.goto(`${base}/?smoothTeammates=1`);
    await page.getByRole("button", { name: "暂不导入" }).click({ timeout: 3000 }).catch(() => {});
    await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: name }) }).first().click();
    const log = page.locator(".msc-teammates-log:visible");
    await log.waitFor();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await page.evaluate(() => { const fx = (window as any).__fx; fx.chunkMs = 50; fx.chunkChars = 12; });
    await page.locator("#teammate-input").fill("Please explain this carefully.");
    await page.locator(".msc-teammates-composer button[type=submit]").click();
    await page.waitForFunction(() => (window as any).__fx.streaming > 0, null, { timeout: 60000 });
    await page.waitForFunction(() => (document.querySelector(".msc-teammates-preview div")?.textContent?.length || 0) > 100);
    const box = await log.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(500);
    const top = await log.evaluate((el: HTMLElement) => el.scrollTop);
    assert.ok(top > 0, "stay above pagination boundary");
    await page.waitForFunction(() => (document.querySelector(".msc-teammates-preview div")?.textContent?.length || 0) > 500);
    const during = await log.evaluate((el: HTMLElement) => el.scrollTop);
    assert.ok(Math.abs(during - top) <= 2, "streaming cannot pull a reader back");
    await page.waitForFunction(() => {
      const fx = (window as any).__fx;
      return fx.requests.length > 0 && fx.completedReplies === fx.requests.length && fx.streaming === 0
        && document.querySelector('.msc-teammates-log[aria-busy="false"]');
    }, null, { timeout: 180000 });
    const end = await log.evaluate((el: HTMLElement) => el.scrollTop);
    assert.ok(Math.abs(end - top) <= 2, "completed reply keeps the reading position");
    const jump = page.locator(".msc-jump-to-latest:visible");
    assert.equal(await jump.count(), 1);
    await jump.click();
    const distance = await log.evaluate((el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop);
    assert.ok(distance <= 80);
    assert.deepEqual(errors, []);
    const unmocked = await page.evaluate(() => (window as any).__fx.unmocked);
    assert.deepEqual(unmocked, []);
    rows.push({ name, top, during, end, distanceAfterJump: distance, errors, unmocked, pass: true });
    await context.close();
  }
  console.log(JSON.stringify({ cpuSlowdown: 4, passed: rows.length, total: 2, rows }, null, 2));
} finally { await browser.close(); }
