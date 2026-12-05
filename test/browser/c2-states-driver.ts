/** Local C2 visual review. Run against smooth-app-server.ts dev; never contacts external services.
 * SMOOTH_BASE=http://127.0.0.1:5894 STUDYWAM_PLAYWRIGHT_PATH=... flock ... node --experimental-strip-types test/browser/c2-states-driver.ts
 * Historical CSS is transformed in Vite's response at its original insertion position, without touching source files.
 * Synthetic state specimens use the product selectors inside the complete app shell; shelf search is the real page.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

type Any = any;
const base = process.env.SMOOTH_BASE || "http://127.0.0.1:5894";
assert.equal(new URL(base).hostname, "127.0.0.1");
const out = process.env.C2_SHOTS || "/home/box/work/studywam-1114/logs/c2-shots";
const files = ["src/msc-theme.css", "src/theme.css", "src/notebooks/notebooks.css", "src/teammates/teammates.css", "src/reviewChat/reviewChat.css", "src/teacherThread/teacherBubbles.css"];
const historical = new Map(files.map(file => ["/" + file, execFileSync("git", ["show", `e38c572e^:${file}`], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 })]));
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const browser = await chromium.launch({ args: ["--disable-gpu", "--force-color-profile=srgb", "--disable-partial-raster"] });
const results: Any[] = [];
try {
for (const phase of ["before", "after"]) for (const width of [390, 1280]) for (const theme of ["day", "night"]) {
  const dir = join(out, phase); mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 860 }, serviceWorkers: "block" });
  const replaced = new Set<string>(); const errors: string[] = []; const failedAssets: string[] = [];
  await context.route("**/*", async (route: Any) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) { await route.abort(); return; }
    const old = historical.get(url.pathname);
    if (phase !== "before" || old === undefined) { await route.continue(); return; }
    const response = await route.fetch(); const body = await response.text();
    assert.match(body, /const __vite__css = [^\n]+/);
    const patched = body.replace(/const __vite__css = [^\n]+/, () => `const __vite__css = ${JSON.stringify(old)}`);
    replaced.add(url.pathname);
    await route.fulfill({ response, body: patched });
  });
  await context.addInitScript((t: string) => localStorage.setItem("studywam-appearance", JSON.stringify({ theme: t, textSize: "medium", motion: "reduce" })), theme);
  const page = await context.newPage(); page.on("pageerror", (error: Error) => errors.push(error.message));
  page.on("response", (response: Any) => { if (response.status() >= 400 && /\.(?:woff2?|css)(?:\?|$)/.test(response.url())) failedAssets.push(response.url()); });
  await page.goto(base + "/notebooks");
  await page.locator(".msc-notebook-shelf-page").waitFor();
  await page.getByRole("button", { name: "暂不导入" }).click({ timeout: 600 }).catch(() => {});
  await page.locator('.msc-common-books input').first().check();
  await page.locator('.msc-shelf-empty-actions .msc-btn-secondary').click();
  await page.locator('.msc-shelf-search input').focus();
  await page.evaluate(() => document.fonts.ready);
  const snap = async (name: string) => { await page.screenshot({ path: join(dir, `${width}-${theme}-${name}.png`), animations: "disabled" }); };
  await snap("shelf-focus");
  // Load exactly the production CSS modules needed by the isolated transient states.
  await page.evaluate(async () => {
    for (const path of ["/src/teammates/teammates.css", "/src/reviewChat/reviewChat.css", "/src/teacherThread/teacherBubbles.css"]) await import(/* @vite-ignore */ path);
    const shelf = document.querySelector<HTMLElement>('.msc-notebook-shelf-page')!;
    shelf.style.display = 'none';
    const panel = document.createElement('section'); panel.id = 'c2-specimens';
    panel.style.cssText = 'padding:20px;max-width:700px;margin:auto;position:relative';
    panel.innerHTML = `<h1>C2 state specimens</h1>
      <button id="c2-primary" type="button" class="msc-btn msc-btn-primary">Save practice</button>
      <p>Multiline composer</p><textarea id="c2-ime" class="msc-home-composer-input is-ime-composing" style="height:90px;max-height:90px;overflow:auto;width:100%"></textarea>
      <p>Teammate composer</p><div class="msc-teammates-composer"><textarea id="c2-mate-ime" class="msc-textarea is-ime-composing" style="height:90px;max-height:90px;overflow:auto;width:100%"></textarea></div>
      <p>Saved state</p><button id="c2-saved" type="button" class="msc-btn msc-btn-secondary msc-btn-saved">Saved</button>
      <div class="msc-review-chat-rate" style="margin-top:16px"><div class="msc-review-chat-buttons"><button class="msc-btn msc-btn-secondary">Remembered</button></div><p class="msc-review-chat-hint">Saving review progress…</p></div>
      <div class="msc-conversation-column is-teacher-bubbles" style="margin-top:8px"><div class="msc-working-line is-bubbles"><div class="msc-line-body"><p class="msc-line-reply">Teacher: subtract the same value on each side.</p><p class="msc-line-chat-ask">Student: then x = 3.</p></div></div></div>`;
    shelf.parentElement!.append(panel);
    for (const id of ['c2-ime', 'c2-mate-ime']) {
      const el = document.getElementById(id) as HTMLTextAreaElement;
      el.value = Array.from({length:12}, (_, i) => `Composing line ${i + 1}`).join('\n');
      el.setSelectionRange(0, 0); el.scrollTop = 0;
    }
  });
  const primary = page.locator('#c2-primary');
  await primary.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  assert.equal(await primary.evaluate((el: HTMLElement) => el.matches(':focus-visible')), true);
  await page.keyboard.down('Space');
  assert.equal(await primary.evaluate((el: HTMLElement) => el.matches(':active')), true);
  const activeFocus = await primary.evaluate((el: HTMLElement) => {
    const s = getComputedStyle(el), ring = getComputedStyle(el, '::before');
    return { outline: s.outlineStyle, offset: s.outlineOffset, ring: ring.borderTopWidth, ringStyle: ring.borderTopStyle };
  });
  if (phase === 'after') { assert.equal(activeFocus.outline, 'solid'); assert.equal(activeFocus.ring, '2px'); assert.equal(activeFocus.ringStyle, 'solid'); }
  await snap('primary-active-focus'); await page.keyboard.up('Space');
  await primary.blur(); await primary.hover(); const box = await primary.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2); await page.mouse.down();
  await snap('primary-active'); await page.mouse.up(); await page.mouse.move(0, 0);
  await snap('ime-top');
  const scroll = await page.evaluate(() => ['c2-ime', 'c2-mate-ime'].map(id => {
    const el = document.getElementById(id)!; el.scrollTop = el.scrollHeight;
    return { id, top: el.scrollTop, height: el.clientHeight, content: el.scrollHeight, attachment: getComputedStyle(el).backgroundAttachment };
  }));
  assert.ok(scroll.every((s: Any) => s.top > 0));
  await snap('ime-scrolled'); await snap('saved');
  await page.locator('#c2-saved').hover(); await snap('saved-hover'); await page.mouse.move(0, 0);
  await snap('review-overlay'); await snap('bubbles');
  const styles = await page.evaluate(() => Object.fromEntries(['c2-primary', 'c2-ime', 'c2-mate-ime', 'c2-saved'].map(id => {
    const el = document.getElementById(id)!; const s = getComputedStyle(el);
    return [id, { shadow: s.boxShadow, image: s.backgroundImage, outline: s.outline, offset: s.outlineOffset }];
  })));
  if (phase === 'before') assert.equal(replaced.size, files.length);
  assert.deepEqual(errors, []); assert.deepEqual(failedAssets, []);
  const unmocked = await page.evaluate(() => (window as Any).__fx.unmocked);
  assert.deepEqual(unmocked, []);
  // Also exercise the real teacher composer with all page/theme overrides present.
  await page.goto(base + '/');
  await page.waitForTimeout(1200);
  if (width < 1024) await page.locator('button', { hasText: '老师' }).first().click();
  const realInput = page.locator('textarea:visible').first();
  await realInput.fill(Array.from({length:14}, (_, i) => `Real composing line ${i + 1}`).join('\n'));
  const realIme = await realInput.evaluate((el: HTMLTextAreaElement) => {
    el.classList.add('is-ime-composing'); el.setSelectionRange(0, 0); el.scrollTop = 0;
    const s = getComputedStyle(el);
    return { classes: el.className, image: s.backgroundImage, shadow: s.boxShadow };
  });
  if (phase === 'after') assert.notEqual(realIme.image, 'none');
  await snap('actual-ime-top');
  const realScroll = await realInput.evaluate((el: HTMLTextAreaElement) => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
  assert.ok(realScroll > 0);
  await snap('actual-ime-scrolled');
  await page.evaluate(() => { (window as Any).__fx.chunkChars = 100000; });
  await realInput.fill('Explain why x + 2 = 5 gives x = 3.');
  await page.locator('.msc-home-send:visible, .msc-chat-send:visible').first().click();
  await page.waitForFunction(() => (window as Any).__fx.completedReplies > 0);
  await page.waitForTimeout(500);
  await snap('actual-bubbles');
  const followup = page.locator('textarea:visible').first();
  await followup.fill(Array.from({length:14}, (_, i) => `Followup composing line ${i + 1}`).join('\n'));
  const followupIme = await followup.evaluate((el: HTMLTextAreaElement) => {
    el.classList.add('is-ime-composing'); el.scrollTop = el.scrollHeight;
    return { classes: el.className, image: getComputedStyle(el).backgroundImage, top: el.scrollTop };
  });
  assert.ok(followupIme.top > 0);
  if (phase === 'after') assert.notEqual(followupIme.image, 'none');
  await snap('actual-followup-ime-scrolled');
  assert.deepEqual(errors, []); assert.deepEqual(failedAssets, []);
  assert.deepEqual(await page.evaluate(() => (window as Any).__fx.unmocked), []);
  results.push({ phase, width, theme, shots: 13, realIme, realScroll, followupIme, replaced: [...replaced], scroll, activeFocus, styles, errors, failedAssets, unmocked });
  await context.close();
}
} finally { await browser.close(); }
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ shots: results.length * 13, results }));
