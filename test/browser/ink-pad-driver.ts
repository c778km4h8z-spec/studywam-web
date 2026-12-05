/** Local full-app H1 acceptance. Run against smooth-app-server build + preview. */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";

const playwrightPath = process.env.STUDYWAM_PLAYWRIGHT_PATH;
if (!playwrightPath) throw new Error("STUDYWAM_PLAYWRIGHT_PATH required");
const { chromium } = await import(playwrightPath);
const base = process.env.SMOOTH_BASE || "http://127.0.0.1:5612";
const shots = "/tmp/studywam-h1-shots";
mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ args: ["--disable-gpu", "--force-color-profile=srgb", "--run-all-compositor-stages-before-draw", "--disable-partial-raster", "--disable-skia-runtime-opts"] });
const results = [];
try {
  for (const width of [390, 1280]) for (const theme of ["day", "night"]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: true, serviceWorkers: "block" });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await context.route("**/*", (route: { request: () => { url: () => string }; continue: () => Promise<void>; abort: () => Promise<void> }) =>
      route.request().url().startsWith(base) ? route.continue() : route.abort());
    await page.addInitScript(({ theme }: { theme: string }) => {
      localStorage.setItem("studywam-locale", "zh");
      for (const key of ["migration-complete", "notebooks-migration-v1"]) localStorage.setItem(`studywam-account-v1:notebooks-local-acceptance:${key}`, "1");
      localStorage.setItem("studywam-appearance", JSON.stringify({ theme, textSize: "medium", motion: "reduce" }));
      localStorage.setItem("studywam-account-v1:notebooks-local-acceptance:error-log", JSON.stringify([{
        id: "h1-example", problem: "Solve x + 2 = 5", subject: "math", status: "active",
        nextReview: "2026-09-01", dateAdded: "2026-09-01", updatedAt: "2026-11-01T12:00:00.000Z",
      }]));
    }, { theme });
    await page.goto(base + "/notebooks/pending?tab=wrong&smoothInk=1");
    await page.getByRole("button", { name: "暂不导入" }).click({ timeout: 1000 }).catch(() => {});
    await page.locator(".msc-notebook-entry-actions button").filter({ hasText: "重做" }).first().click({ timeout: 10000 }).catch(async (error: Error) => {
      console.error(await page.locator("body").innerText()); throw error;
    });
    await page.waitForTimeout(1000);
    if (width < 1024) await page.locator("button", { hasText: "老师" }).first().click();
    await page.getByRole("button", { name: "手写答题纸", exact: true }).click({ timeout: 10000 }).catch(async (error: Error) => { console.error(await page.locator("body").innerText()); throw error; });
    const canvas = page.locator(".msc-ink-pad canvas");
    await canvas.scrollIntoViewIfNeeded();
    assert.equal(await canvas.evaluate((element: HTMLCanvasElement) => getComputedStyle(element).touchAction), "none");
    const box = await canvas.boundingBox();
    assert.ok(box);
    const scrollBefore = await page.evaluate(() => [...document.querySelectorAll("*")].filter(el => el.scrollTop).map(el => [el.className, el.scrollTop]));
    // Browser touch events through CDP, followed by a real mouse stroke.
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + 30, y: box.y + 40 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: box.x + 100, y: box.y + 90 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const scrollAfter = await page.evaluate(() => [...document.querySelectorAll("*")].filter(el => el.scrollTop).map(el => [el.className, el.scrollTop]));
    assert.deepEqual(scrollAfter, scrollBefore);
    await page.mouse.move(box.x + 25, box.y + 120); await page.mouse.down();
    await page.mouse.move(box.x + 125, box.y + 160, { steps: 8 }); await page.mouse.up();
    await page.getByRole("button", { name: "橡皮", exact: true }).click();
    await page.mouse.move(box.x + 70, box.y + 145); await page.mouse.down(); await page.mouse.up();
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    const liveInk = await canvas.evaluate((element: HTMLCanvasElement) => {
      const data = element.getContext("2d")!.getImageData(0, 0, element.width, element.height).data;
      let dark = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i]! < 100 && data[i + 3]! > 0) dark++;
      return { dark, width: element.width, height: element.height };
    });
    assert.ok(liveInk.dark > 0, JSON.stringify(liveInk));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const screenshot = await page.screenshot({ animations: "disabled", path: `${shots}/${width}-${theme}-ink.png` });
    const visibleInk = await page.evaluate(async ({ png, rect }: { png: string; rect: { x: number; y: number; width: number; height: number } }) => {
      const image = new Image(); image.src = "data:image/png;base64," + png; await image.decode();
      const sample = document.createElement("canvas"); sample.width = image.width; sample.height = image.height;
      const context = sample.getContext("2d")!; context.drawImage(image, 0, 0);
      const pixels = context.getImageData(Math.max(0, rect.x + 3), Math.max(0, rect.y + 3), Math.max(1, rect.width - 6), Math.max(1, Math.min(rect.height - 6, image.height - rect.y - 6))).data;
      let dark = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! < 100 && pixels[i + 1]! < 100 && pixels[i + 2]! < 100) dark++;
      return dark;
    }, { png: screenshot.toString("base64"), rect: await canvas.boundingBox() });
    assert.ok(visibleInk > 0, "visible screenshot must contain ink");
    await page.getByRole("button", { name: "完成", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector(".msc-ink-pad canvas") && !!document.querySelector(".msc-redo-recall-tools ~ .msc-img-strip img, .msc-redo-preparation img"));
    const preview = page.locator(".msc-redo-preparation img").last();
    await preview.evaluate((image: HTMLImageElement) => image.decode());
    const dimensions = await preview.evaluate((image: HTMLImageElement) => ({ width: image.naturalWidth, height: image.naturalHeight }));
    assert.ok(dimensions.width > 0 && Math.max(dimensions.width, dimensions.height) <= 1568);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    assert.ok(await page.locator("nav").count());
    // Existing session sender must carry the generated attachment in recallImages.
    await page.locator(".msc-redo-start").click();
    await page.waitForFunction(() => (window as unknown as { __fx: { requests: unknown[] } }).__fx.requests.length > 0);
    const requestHasImage = await page.evaluate(() => JSON.stringify((window as unknown as { __fx: { requests: unknown[] } }).__fx.requests).includes('"type":"image"'));
    assert.equal(requestHasImage, true);
    assert.deepEqual(errors, []);
    results.push({ width, theme, dimensions, liveInk, visibleInk, touchScrollStable: true, requestHasImage });
    await context.close();
  }
  console.log(JSON.stringify({ results, shots }, null, 2));
} finally { await browser.close(); }
