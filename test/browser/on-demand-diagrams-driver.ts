// STUDYWAM_PLAYWRIGHT_PATH=/path/to/playwright-core/index.mjs CHROME_PATH=/usr/bin/chromium
// node --experimental-strip-types test/browser/on-demand-diagrams-driver.ts
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createOnDemandDiagramsAppServer, ON_DEMAND_DIAGRAMS_ORIGIN } from "./on-demand-diagrams-app-server.ts";

const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const output = process.env.STUDYWAM_SCREENSHOTS || "/tmp/studywam-on-demand-diagrams";
await mkdir(output, { recursive: true });
const server = await createOnDemandDiagramsAppServer();
const internalText = /node-eval|<\s*\/?\s*node(?:-[a-z]*)?|schemaVersion|"verdict"|"source"\s*:\s*"ai"/i;
const malformedNode = '<node-evaluation">{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>';
const results: Record<string, unknown>[] = [];
let browser: any, activePage: any;

function chemistry(locale: string) {
  const en = locale === "en";
  const spec = { schemaVersion: 1, type: "plot", title: en ? "Relative rate" : "相对速率",
    alt: en ? "Relative rate is proportional to relative concentration." : "相对速率与相对浓度成正比。",
    x: [0, 2], y: [0, 2], axes: { x: "c/c0", y: "v/v0" },
    fns: [{ expr: "x", label: en ? "Given proportionality" : "题设正比关系", role: "given" }] };
  const problem = en
    ? "The chemistry problem states v is proportional to c. Please draw relative rate v/v0 against relative concentration c/c0, without inventing a rate constant or experimental measurements."
    : "化学题已知速率 v 与浓度 c 成正比。请画相对速率 v/v0 对相对浓度 c/c0 的图，不补造速率常数或实验数据。";
  const opening = en ? "Use the proportionality given in the problem." : "使用题目已知的正比关系。";
  const tail = en ? "Compare the two relative quantities on this line." : "沿着这条直线比较两个相对量。";
  return { spec, problem, opening, tail, text: `${opening}\n${malformedNode}\n<diagram>${JSON.stringify(spec)}</diagram>\n${tail}\n${malformedNode}` };
}

async function queue(page: any, text: string, extras: Record<string, unknown> = {}) {
  await page.evaluate((scenario: unknown) => (window as any).onDemandDiagramFixture.scenarios.push(scenario), { text, ...extras });
}
async function clean(page: any) {
  assert.doesNotMatch(await page.locator("body").innerText(), internalText);
  assert.deepEqual(await page.evaluate(() => (window as any).onDemandDiagramFixture.leaks), [], "transient internal text leaked");
}
async function finished(page: any, expected: string) {
  await page.waitForFunction((text: string) => {
    const send = document.querySelector(".msc-chat-send"), label = send?.getAttribute("aria-label");
    return document.body.innerText.includes(text) && send && label !== "Stop" && label !== "停止"
      && !document.querySelector(".msc-line-item-pending");
  }, expected);
  await clean(page);
}
async function followup(page: any, text: string) {
  await page.locator(".msc-chat-composer textarea").fill(text);
  await page.locator(".msc-chat-send").click();
}
async function rawHistory(page: any): Promise<any[]> {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("study-wam-local", 3);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, all = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
      all.onsuccess = () => { db.close(); resolve(all.result); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }));
}
async function saved(page: any, expected: string) {
  await page.waitForFunction((text: string) => new Promise<boolean>((resolve, reject) => {
    const request = indexedDB.open("study-wam-local", 3);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, all = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
      all.onsuccess = () => { db.close(); resolve(all.result.some(s => s.messages?.some((m: any) => m.role === "assistant" && String(m.displayText).includes(text)))); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }), expected);
  const records = await rawHistory(page);
  for (const session of records) for (const message of session.messages || []) if (message.role === "assistant") {
    assert.doesNotMatch(message.displayText, internalText);
    assert.doesNotMatch(message.displayText, /<\/?diagram>/, "saved body must not retain diagram markers");
  }
  return records.find(s => s.messages?.some((m: any) => m.role === "assistant" && String(m.displayText).includes(expected)));
}
async function assertDiagramRequest(page: any) {
  const request = await page.evaluate(() => (window as any).onDemandDiagramFixture.requests.at(-1));
  const assistants = request.messages.filter((m: any) => m.role === "assistant");
  assert.ok(assistants.some((m: any) => String(m.content).includes("<diagram>") && String(m.content).includes('"expr":"x"')), "restored diagram must re-enter request context");
  for (const message of assistants) assert.doesNotMatch(JSON.stringify(message.content), /node-eval|"source"\s*:\s*"ai"/, "metadata must stay out of assistant context");
}
async function enlarge(page: any) {
  const button = page.locator(".msc-diagram-actions button").first();
  await button.click();
  await page.locator('.msc-diagram-modal[role=dialog] svg[role="img"]').waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".msc-diagram-modal").waitFor({ state: "detached" });
  assert.ok(await button.evaluate((el: HTMLElement) => document.activeElement === el), "preview must restore focus");
}

try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"] });
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) {
    const height = width === 390 ? 844 : 900;
    const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
    const page = await context.newPage(); activePage = page; page.setDefaultTimeout(20_000);
    const errors: string[] = [], blockedExternal: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: any) => {
      const expected = /manual-payment/.test(message.location().url) && /status of 403/.test(message.text());
      if (message.type() === "error" && !expected) errors.push(message.text());
    });
    await context.route("**/*", async (route: any) => {
      if (new URL(route.request().url()).origin === ON_DEMAND_DIAGRAMS_ORIGIN) await route.continue();
      else { blockedExternal.push(route.request().url()); await route.abort(); }
    });
    const url = (path = "/") => `${ON_DEMAND_DIAGRAMS_ORIGIN}${path}?theme=${theme}&locale=${locale}`;
    const key = `${width}-${theme}-${locale}`, chem = chemistry(locale), en = locale === "en";
    await page.goto(url());
    await page.locator(".msc-home-composer textarea").waitFor();
    await page.locator(".msc-subject-pill").filter({ hasText: /^(化学|Chemistry)$/ }).click();
    if (width === 390) {
      await page.locator(".msc-mobile-menu").click();
      await page.locator(".msc-nav-drawer").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".msc-nav-drawer").waitFor({ state: "detached" });
    } else assert.ok(await page.locator(".msc-desktop-sidebar").isVisible());
    const holdAfter = chem.text.indexOf("<diagram>") + "<diagram>".length;
    await queue(page, chem.text, { holdAfter });
    await page.locator(".msc-home-composer textarea").fill(chem.problem);
    await page.locator(".msc-home-send").click();
    await page.waitForFunction(() => (window as any).onDemandDiagramFixture.held);
    await page.locator('.msc-diagram[data-state="drawing"] .msc-diagram-pending').waitFor();
    assert.equal(await page.locator(".msc-diagram svg").count(), 0, "pending graph must not render a half graph");
    await clean(page);
    await page.screenshot({ path: `${output}/pending-${key}.png` });
    await page.evaluate(() => (window as any).onDemandDiagramFixture.release());
    await finished(page, chem.tail);
    assert.equal(await page.locator('.msc-diagram[data-state="done"] svg').count(), 1);
    const graphText = await page.locator(".msc-diagram").innerText();
    assert.ok(graphText.includes("c/c0") && graphText.includes("v/v0"));
    assert.doesNotMatch(await page.locator(".msc-diagram svg").evaluate((el: SVGElement) => el.outerHTML), /NaN|Infinity/);
    assert.equal(await page.locator("[data-node-state=stuck]").count(), 0, "malformed adjacent node cannot fabricate a judgement");
    await enlarge(page);
    const firstSaved = await saved(page, chem.tail);
    assert.equal(firstSaved.subject, "chemistry");
    const firstDiagram = firstSaved.messages.find((m: any) => m.diagrams?.length)?.diagrams;
    assert.equal(firstDiagram.length, 1);
    assert.equal(firstDiagram[0].spec.fns[0].expr, "x");
    assert.equal(firstDiagram[0].spec.fns[0].role, "given");
    assert.equal(firstDiagram[0].spec.series?.length || 0, 0, "no experimental measurements are invented");
    assert.ok(firstDiagram[0].at > 0, "diagram must retain its position inside the answer");
    const geometry = await page.evaluate(() => ({ documentWidth: document.documentElement.scrollWidth, viewport: innerWidth,
      height: innerHeight, renderedTheme: document.querySelector(".msc-app")?.getAttribute("data-theme"),
      sidebar: [...document.querySelectorAll(".msc-desktop-sidebar")].some(el => el.getClientRects().length > 0),
      mobileMenu: [...document.querySelectorAll(".msc-mobile-menu")].some(el => el.getClientRects().length > 0),
      composer: !!document.querySelector(".msc-chat-composer") }));
    assert.ok(geometry.documentWidth <= width + 1, JSON.stringify(geometry));
    assert.equal(geometry.height, height);
    assert.equal(geometry.renderedTheme, theme);
    assert.ok(geometry.composer);
    await page.screenshot({ path: `${output}/complete-${key}.png` });

    // A full reload resets the mock request counter, but does not seed or replace IDB.
    await page.goto(url("/history"));
    await page.locator(".msc-subject-pill").filter({ hasText: /^(化学|Chemistry)$/ }).click();
    await page.locator(".msc-history-card-open").first().click();
    await finished(page, chem.tail);
    assert.equal(await page.evaluate(() => (window as any).onDemandDiagramFixture.requests.length), 0);
    assert.equal(await page.locator('.msc-diagram[data-state="done"] svg').count(), 1);
    const reopened = await saved(page, chem.tail);
    assert.deepEqual(reopened.messages.find((m: any) => m.diagrams?.length)?.diagrams, firstDiagram);
    const noGraphTail = en ? "A table is sufficient for this comparison." : "这个比较用表格即可。";
    const noGraph = `${en ? "The same ratios can be stated without another picture." : "同样的比例也可以不再画图。"}\n\n| c/c0 | v/v0 |\n| --- | --- |\n| 1 | 1 |\n| 2 | 2 |\n\n${noGraphTail}`;
    const userText = en ? "Use words and a table for 1 < 2; no additional graph is needed." : "用文字和表格比较 1 < 2，这轮不需要再画图。";
    await queue(page, noGraph);
    await followup(page, userText);
    await finished(page, noGraphTail);
    await assertDiagramRequest(page);
    assert.ok((await page.locator("body").innerText()).includes("1 < 2"), "user mathematical comparison must survive");
    assert.equal(await page.locator(".msc-diagram").count(), 1, "text/table turn must not force a new graph or placeholder");
    const tableSaved = await saved(page, noGraphTail);
    const tableMessage = tableSaved.messages.find((m: any) => String(m.displayText).includes(noGraphTail));
    assert.equal(tableMessage.diagrams, undefined);
    await page.screenshot({ path: `${output}/text-table-${key}.png` });
    await page.goto(url("/history"));
    await page.locator(".msc-subject-pill").filter({ hasText: /^(化学|Chemistry)$/ }).click();
    await page.locator(".msc-history-card-open").first().click();
    await finished(page, noGraphTail);
    assert.equal(await page.locator(".msc-diagram").count(), 1);
    assert.equal(await page.evaluate(() => (window as any).onDemandDiagramFixture.requests.length), 0);

    const checks = ["complete app shell", "explicit relative chemistry graph", "character stream pending", "final SVG", "adjacent malformed node hidden", "enlarge/Escape/focus", "actual IDB diagram/spec/position", "history reload zero requests", "restored diagram request context", "optional text/table no new graph", "ordinary user comparison preserved", "text/table history reopen"];
    // Additional recovery/forbid checks in two representative full-app configurations.
    if ((width === 1280 && theme === "day" && locale === "zh") || (width === 390 && theme === "night" && locale === "en")) {
      const stoppedText = `Stop prefix.\n${malformedNode}\n<diagram>{"schemaVersion":1`;
      await queue(page, stoppedText, { holdAfter: stoppedText.length });
      await followup(page, en ? "Stop this test drawing." : "停止这次测试绘图。");
      await page.waitForFunction(() => (window as any).onDemandDiagramFixture.held);
      await page.locator(".msc-diagram-pending").waitFor();
      await page.locator(".msc-chat-send").click();
      await page.locator(".msc-confirm-dialog .msc-btn-primary").click();
      await page.locator(".msc-ai-error button:not(:disabled)").waitFor();
      assert.equal(await page.locator(".msc-diagram-pending").count(), 0);
      await clean(page);
      const stoppedSaved = await saved(page, "Stop prefix.");
      assert.ok(stoppedSaved.messages.some((m: any) => m.generationStatus === "incomplete"));
      const before = await page.evaluate(() => (window as any).onDemandDiagramFixture.requests.length);
      const stopRetryTail = "Stopped drawing retry complete.";
      await queue(page, chem.text.replace(chem.tail, stopRetryTail));
      await page.locator(".msc-ai-error button").click();
      await finished(page, stopRetryTail);
      assert.equal(await page.evaluate(() => (window as any).onDemandDiagramFixture.requests.length), before + 1);
      const retrySaved = await saved(page, stopRetryTail);
      assert.equal(retrySaved.messages.find((m: any) => String(m.displayText).includes(stopRetryTail)).diagrams.length, 1);
      assert.equal(await page.locator(".msc-line-item").filter({ hasText: stopRetryTail }).locator('.msc-diagram[data-state="done"] svg[role="img"]').count(), 1);

      const badTail = en ? "Use the safe text alternative." : "先使用可靠的文字版。";
      await queue(page, `${malformedNode}\n<diagram>{"schemaVersion":9,"alt":"Text alternative"}</diagram>\n${badTail}`);
      await followup(page, en ? "Show a failed descriptor recovery." : "演示无效描述的恢复。");
      await finished(page, badTail);
      await page.locator(".msc-diagram-failed button").waitFor();
      const beforeRedraw = await page.evaluate(() => (window as any).onDemandDiagramFixture.requests.length);
      const redrawTail = "Failed descriptor redraw complete.";
      await queue(page, chem.text.replace(chem.tail, redrawTail));
      await page.locator(".msc-diagram-failed button").click();
      await finished(page, redrawTail);
      assert.equal(await page.evaluate(() => (window as any).onDemandDiagramFixture.requests.length), beforeRedraw + 1);
      assert.equal(await page.locator(".msc-line-item").filter({ hasText: redrawTail }).locator('.msc-diagram[data-state="done"] svg[role="img"]').count(), 1);
      const redrawSaved = await saved(page, redrawTail);
      assert.equal(redrawSaved.messages.find((m: any) => String(m.displayText).includes(redrawTail)).diagrams.length, 1);
      await clean(page);

      await queue(page, `Stream error safe.\n${malformedNode}\n<diagram>{"schemaVersion":`, { finish: "error" });
      await followup(page, en ? "Simulate a stream error." : "模拟流式错误。");
      await page.locator(".msc-ai-error button:not(:disabled)").waitFor();
      assert.equal(await page.locator(".msc-diagram-pending").count(), 0);
      await clean(page);
      await queue(page, "Stream retry safe.");
      await page.locator(".msc-ai-error button").click();
      await finished(page, "Stream retry safe.");
      await saved(page, "Stream retry safe.");

      // Synthetic practice history enters through the actual restoration boundary.
      await page.evaluate(() => new Promise<void>((resolve, reject) => {
        const request = indexedDB.open("study-wam-local", 3);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result, tx = db.transaction("study-sessions", "readwrite"), ownerId = "notebooks-local-acceptance";
          tx.objectStore("study-sessions").put({ id: `session:${ownerId}:forbid-qa`, localId: "forbid-qa", ownerId,
            title: "Forbid QA", problem: "Find the vertex of y=x^2-2x+3.", subject: "math", historyType: "solve",
            diagramForbid: ["(1, 2)"], createdAt: "2026-10-10T07:00:00Z", updatedAt: "2026-10-10T23:00:00Z", hadImage: false,
            messages: [{ id: "forbid-u", role: "user", displayText: "Find the vertex of y=x^2-2x+3.", hadImage: false },
              { id: "forbid-a", role: "assistant", displayText: "Practice prompt.", hadImage: false }] });
          tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => { db.close(); reject(tx.error); };
        };
      }));
      await page.goto(url("/history"));
      await page.locator(".msc-history-card-open").filter({ hasText: "Forbid QA" }).click();
      await finished(page, "Practice prompt.");
      const forbidTail = "Forbid check complete.";
      const forbidSpec = { schemaVersion: 1, type: "plot", title: "Given parabola", alt: "A parabola opens upward.", x: [-1, 3],
        fns: [{ expr: "x^2-2x+3", label: "Given expression", role: "given" }], points: [{ x: 1, y: 2, label: "Vertex (1, 2)", role: "given" }] };
      await queue(page, `<diagram>${JSON.stringify(forbidSpec)}</diagram>\n${malformedNode}\n${forbidTail}`);
      await followup(page, en ? "Draw the curve without giving away the requested vertex." : "画出曲线，不标出要求学生求的顶点答案。");
      await finished(page, forbidTail);
      const forbidRequest = await page.evaluate(() => (window as any).onDemandDiagramFixture.requests.at(-1));
      assert.deepEqual(forbidRequest.diagramForbid, ["(1, 2)"]);
      assert.doesNotMatch(await page.locator(".msc-diagram").innerText(), /Vertex|\(1,\s*2\)/);
      const forbidSaved = await saved(page, forbidTail);
      assert.deepEqual(forbidSaved.diagramForbid, ["(1, 2)"]);
      assert.equal(forbidSaved.messages.at(-1).diagrams[0].spec.points[0].label || "", "");
      await page.screenshot({ path: `${output}/recovery-forbid-${key}.png` });
      checks.push("stop removes pending/saves incomplete", "single retry one request", "invalid descriptor fallback/redraw", "stream error/retry", "restored practice forbid request/render/save");
    }
    assert.deepEqual(await page.evaluate(() => (window as any).onDemandDiagramFixture.unmocked), []);
    assert.deepEqual(blockedExternal, [], "no external request should be attempted");
    assert.deepEqual(errors, [], JSON.stringify(errors));
    results.push({ width, height, theme, locale, geometry, checks });
    await writeFile(`${output}/report.json`, JSON.stringify({ syntheticOnly: true, origin: ON_DEMAND_DIAGRAMS_ORIGIN, results }, null, 2));
    await context.close();
  }
  console.log(JSON.stringify({ output, results }, null, 2));
} catch (error) {
  if (activePage && !activePage.isClosed()) {
    await activePage.screenshot({ path: `${output}/failure.png` });
    const state = await activePage.evaluate(() => ({ body: document.body.innerText, fixture: (window as any).onDemandDiagramFixture }));
    await writeFile(`${output}/failure-state.json`, JSON.stringify({ error: String(error), state }, null, 2));
  }
  throw error;
} finally { await browser?.close(); await server.close(); }
