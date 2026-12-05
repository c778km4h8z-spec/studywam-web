/** C3: full-shell typography review; run against smooth-app-server.ts build + preview.
 * SMOOTH_BASE / STUDYWAM_PLAYWRIGHT_PATH / C3_SHOTS customize local input/output.
 * Both languages x 390/768/1000/1280 x day/night. All data and transport are synthetic.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
type Any = any;
const base = process.env.SMOOTH_BASE || "http://127.0.0.1:5458";
assert.equal(new URL(base).hostname, "127.0.0.1");
const out = process.env.C3_SHOTS || "/home/box/work/studywam-1114/logs/c3-shots/targeted";
mkdirSync(out, { recursive: true });
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const browser = await chromium.launch({ args: ["--disable-gpu", "--force-color-profile=srgb"] });
const rows: Any[] = [];
try {
  for (const locale of ["zh", "en"]) for (const width of [390, 768, 1000, 1280]) for (const theme of ["day", "night"]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block" });
    await context.route("**/*", (route: Any) => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    await context.addInitScript(({ locale, theme }: { locale: string; theme: string }) => {
      localStorage.setItem("studywam-locale", locale);
      localStorage.setItem("studywam-appearance", JSON.stringify({ theme, textSize: "medium", motion: "reduce" }));
      localStorage.setItem("studywam-new-device-import-seen:notebooks-local-acceptance", "1");
    }, { locale, theme });
    const page = await context.newPage(), errors: string[] = [], failedAssets: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("response", (response: Any) => { if (response.status() >= 400 && /\.(woff2?|css)(\?|$)/.test(response.url())) failedAssets.push(response.url()); });
    const query = "?smoothVisuals=1&smoothTeammates=1";
    const load = async (path: string) => {
      await page.goto(base + path + query);
      await page.locator(".msc-app").waitFor();
      await page.waitForTimeout(1000);
      await page.getByRole("button", { name: locale === "en" ? "Not now" : "暂不导入", exact: true }).click({ timeout: 300 }).catch(() => {});
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await page.evaluate(() => localStorage.getItem("studywam-locale")), locale);
      assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontSynthesisWeight), "none");
    };
    const snap = async (name: string) => {
      const file = `${locale}-${width}-${theme}-${name}.png`;
      await page.screenshot({ path: join(out, file), animations: "disabled" });
      assert.deepEqual(await page.evaluate(() => (window as Any).__fx.unmocked), []);
      rows.push({ file, url: page.url(), horizontalOverflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        unmocked: await page.evaluate(() => (window as Any).__fx.unmocked.slice()) });
    };
    await load("/"); await snap("home");
    if (width < 1024) await page.locator(".msc-mates-row").filter({ hasText: locale === "en" ? "Teacher" : "老师" }).first().click();
    const input = page.locator("textarea:visible").first();
    await input.fill("Minimum 最小值 of f(x)=2(x-1)²+3?");
    await page.evaluate(() => { const fx = (window as Any).__fx; fx.chunkMs = 1; fx.chunkChars = 1000; });
    await page.locator(".msc-home-send:visible, .msc-chat-send:visible").first().click();
    await page.waitForFunction(() => { const fx = (window as Any).__fx; return fx.completedReplies > 0 && fx.streaming === 0 && !document.querySelector(".msc-line-item-pending"); }, null, { timeout: 60000 });
    await snap("teacher");
    for (const [title, name] of [["D3 Mate", "private"], ["D3 Group", "group"], ["C3 Study room", "room"]]) {
      await load("/");
      await page.locator(".msc-mates-row").filter({ hasText: title }).first().click();
      await page.locator(name === "room" ? ".msc-room .msc-teammates-message" : ".msc-teammates-log .msc-teammates-message").first().waitFor();
      await snap(name);
      if (name === "group") {
        await page.locator(".msc-mates-edit:visible").click();
        await page.locator(".msc-mates-group-form").waitFor(); await snap("group-settings");
      }
      if (name === "room") {
        await page.locator(".msc-room-head .msc-mates-chat-actions button").click();
        await page.locator("#room-panel").waitFor(); await snap("room-members");
      }
    }
    for (const path of ["/subscription", "/settings", "/memory"]) {
      await load(path);
      if (path === "/memory") { await page.locator(".msc-memory-block-head").first().click(); await page.locator(".msc-memory-content").first().waitFor(); }
      await snap(path.slice(1));
      if (path === "/subscription") {
        await page.locator(".subscription-topup-section button.subscription-card").first().click();
        const gate = page.locator(".subscription-topup-section .payment-gate");
        await gate.waitFor(); await gate.scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
        await snap("payment-topup");
      }
      if (path === "/settings") {
        await page.goto(base + "/settings" + query + "#teacher");
        await page.locator(".msc-bot-profile-group").first().waitFor();
        await snap("teacher-settings");
      }
    }
    // Product selectors in the real shell: transient batch panels need an image/model request otherwise.
    // Text below is synthetic fixture content; no product copy is added.
    await load("/");
    for (const path of ["src/teammates/botProfiles.css", "src/teammates/teammatesPage.css"]) await page.addStyleTag({ content: readFileSync(new URL("../../" + path, import.meta.url), "utf8") });
    await page.evaluate(() => {
      const host = document.querySelector(".msc-main-column")!;
      Array.from(host.children).forEach(el => (el as HTMLElement).style.display = "none");
      const panel = document.createElement("section"); panel.id = "c3-specimens";
      panel.style.cssText = "padding:24px;overflow:auto";
      panel.innerHTML = `<div class="msc-batch-check-result"><p class="msc-batch-check-title">检查结果 Check results</p><p class="msc-batch-check-remainder">还有两题待核对 Two questions remain</p></div>
        <div class="msc-question-choice-panel"><p class="msc-question-choice-title">选择题目 Choose a question</p><p class="msc-batch-progress-remaining">选择一道继续 Continue with one question</p></div>
        <div class="msc-batch-progress"><p class="msc-batch-progress-head">批改进度 Review progress</p><p class="msc-batch-progress-remaining">还剩两题 Two remaining</p></div>
        <details class="msc-generated-shelf" open><summary>生成内容 Generated content</summary><p>这是正文 This is body text</p></details>
        <div class="msc-bot-profiles"><fieldset class="msc-bot-profile-group"><legend>老师 Teacher</legend><label>说话风格 Speaking style</label></fieldset></div>
        <fieldset class="msc-mates-group-members"><legend>群聊成员 Group members</legend><label class="msc-mates-check">小明 Alex</label></fieldset>`;
      host.append(panel);
    });
    const hierarchy = await page.evaluate(() => {
      const pairs = [[".msc-batch-check-title", ".msc-batch-check-remainder"], [".msc-generated-shelf summary", ".msc-generated-shelf p"], [".msc-bot-profile-group legend", ".msc-bot-profile-group label"], [".msc-mates-group-members legend", ".msc-mates-check"]];
      return pairs.map(([title, body]) => { const t = getComputedStyle(document.querySelector(title)!), b = getComputedStyle(document.querySelector(body)!); return { title, titleSize: t.fontSize, bodySize: b.fontSize, titleColor: t.color, bodyColor: b.color, distinct: t.fontSize !== b.fontSize || t.color !== b.color }; });
    });
    assert.ok(hierarchy.every((row: Any) => row.distinct), JSON.stringify(hierarchy));
    await snap("hierarchy");
    assert.deepEqual(errors, []); assert.deepEqual(failedAssets, []);
    rows.push({ locale, width, theme, hierarchy, errors, failedAssets });
    writeFileSync(join(out, "results.json"), JSON.stringify(rows, null, 2));
    await context.close();
  }
  console.log(JSON.stringify({ shots: rows.filter(row => row.file).length, contexts: 16, results: join(out, "results.json") }));
} finally { await browser.close(); }
