/** Full application Chromium acceptance. All identities and model responses are synthetic. */
// STUDYWAM_PLAYWRIGHT_PATH=/opt/codex/runtimes/cua/lib/node_modules/playwright-core/index.mjs
// CHROME_PATH=/usr/bin/chromium node --experimental-strip-types test/browser/selected-reply-driver.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createSelectedReplyAppServer, SELECTED_REPLY_ORIGIN } from "./selected-reply-app-server.ts";

const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const output = process.env.STUDYWAM_SELECTED_REPLY_OUTPUT || "docs/verification/selected-reply";
const smoke = process.env.STUDYWAM_SELECTED_REPLY_SMOKE === "1";
const smokeMode = smoke && ["solve", "chat", "explain"].includes(process.env.STUDYWAM_SELECTED_REPLY_SMOKE_MODE || "")
  ? process.env.STUDYWAM_SELECTED_REPLY_SMOKE_MODE : undefined;
const smokeWidth = smoke && process.env.STUDYWAM_SELECTED_REPLY_SMOKE_WIDTH === "390" ? 390 : 1280;
const smokeTheme = smoke && process.env.STUDYWAM_SELECTED_REPLY_SMOKE_THEME === "night" ? "night" : "day";
const smokeLocale = smoke && process.env.STUDYWAM_SELECTED_REPLY_SMOKE_LOCALE === "en" ? "en" : "zh";
const started = new Date().toISOString();
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const results: Record<string, any>[] = [];
const sourceHashes: Record<string, string> = {};
const changedPaths = [execFileSync("git", ["diff", "--name-only", "origin/main"], { encoding: "utf8" }),
  execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { encoding: "utf8" })]
  .join("\n").split("\n").filter(path => /^(src|shared|cloudflare|test)\//.test(path));
const sourcePaths = [...new Set([...changedPaths, "package.json", "package-lock.json", "vite.config.js",
  "test/browser/teaching-reply-5cd-app-bootstrap.ts", "test/browser/a4-app-auth.ts"] )];
await mkdir(output, { recursive: true });
for (const path of sourcePaths) {
  try { sourceHashes[path] = createHash("sha256").update(await readFile(path)).digest("hex"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

type Mode = "solve" | "chat" | "explain";
type Case = { width: number; height: number; theme: string; locale: string; reduced?: boolean };
let browser: any;
let server: Awaited<ReturnType<typeof createSelectedReplyAppServer>> | undefined;
let activePage: any;
let activeErrors: string[] = [];
let activeExternal: string[] = [];

async function count(page: any) { return page.evaluate(() => (window as any).selectedReplyFixture.requests.length); }
async function queue(page: any, text: string, extras: Record<string, unknown> = {}) {
  await page.evaluate((scenario: unknown) => (window as any).selectedReplyFixture.scenarios.push(scenario), { text, ...extras });
}
async function composer(page: any, mode: Mode) {
  if (mode === "explain") return page.locator(".msc-followup-composer input");
  return page.locator(".msc-chat-composer textarea");
}
async function send(page: any, mode: Mode, text: string) {
  await (await composer(page, mode)).fill(text);
  await page.locator(".msc-chat-send").click();
}
async function finished(page: any, expected: string) {
  await page.waitForFunction((text: string) => {
    const send = document.querySelector(".msc-chat-send");
    const answerVisible = [...document.querySelectorAll<HTMLElement>("[data-study-message-id]")].some(answer => answer.innerText.includes(text));
    return answerVisible && send && !["Stop", "停止"].includes(send.getAttribute("aria-label") || "")
      && !document.querySelector(".msc-line-item-pending, .msc-thinking-status");
  }, expected);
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
async function saved(page: any, text: string) {
  await page.waitForFunction((expected: string) => new Promise((resolve, reject) => {
    const request = indexedDB.open("study-wam-local", 3);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, all = db.transaction("study-sessions", "readonly").objectStore("study-sessions").getAll();
      all.onsuccess = () => { db.close(); resolve(all.result.some(s => s.messages?.some((m: any) => m.role === "assistant" && String(m.displayText || "").includes(expected)))); };
      all.onerror = () => { db.close(); reject(all.error); };
    };
  }), text);
  return (await rawHistory(page)).find(s => s.messages?.some((m: any) => m.role === "assistant" && String(m.displayText || "").includes(text)));
}
function url(config: Case, mode: Mode | "history" = "solve") {
  return `${SELECTED_REPLY_ORIGIN}${mode === "solve" ? "/" : `/${mode}`}?theme=${config.theme}&locale=${config.locale}`;
}
async function setup(config: Case, mode: Mode) {
  const context = await browser.newContext({ viewport: { width: config.width, height: config.height }, serviceWorkers: "block",
    hasTouch: config.width === 390,
    reducedMotion: config.reduced ? "reduce" : "no-preference", permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage(); activePage = page; page.setDefaultTimeout(45_000);
  const errors: string[] = [], external: string[] = [];
  activeErrors = errors; activeExternal = external;
  page.on("pageerror", (error: Error) => errors.push(error.message));
  page.on("console", (message: any) => { if (message.type() === "error") errors.push(message.text()); });
  await context.route("**/*", async (route: any) => {
    if (new URL(route.request().url()).origin === SELECTED_REPLY_ORIGIN) await route.continue();
    else { external.push(route.request().url()); await route.abort(); }
  });
  await page.goto(url(config, mode), { timeout: 60_000 });
  await page.locator(".msc-app").waitFor({ timeout: 60_000 });
  await page.waitForFunction(() => !!(window as any).selectedReplyFixture);
  if (config.width === 390) {
    await page.locator(".msc-mobile-menu").click(); await page.locator(".msc-nav-drawer").waitFor();
    await page.keyboard.press("Escape"); await page.locator(".msc-nav-drawer").waitFor({ state: "detached" });
  } else await page.locator(".msc-desktop-sidebar").waitFor();
  return { context, page, errors, external };
}
async function explainFeedback(page: any, en: boolean, problem: string) {
    const toggle = page.locator(".msc-problem-bar-toggle-button");
    if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    await page.locator("#explain-problem-input").fill(problem);
    const student = en ? "I compared the two known quantities." : "我比较了两个已知量。";
    await page.locator(".msc-explanation-input").fill(student);
    await queue(page, JSON.stringify({ verdict: en ? "Compare the known and unknown quantities." : "比较已知量和未知量。",
      correct: [en ? "You identified the known quantities." : "你找到了已知量。"], missed: [en ? "Explain the next step." : "解释下一步。"],
      next: en ? "State why this comparison works." : "说明这个比较为什么成立。", score: { earned: 2, total: 4 },
      annotations: [{ quote: student, start: 0, end: student.length, comment: en ? "Explain the comparison." : "解释这个比较。", kind: "question" }],
      takeaway: en ? "Compare quantities before calculating." : "先比较数量再计算。" }));
    await page.locator(".msc-session-primary").click(); await page.locator(".msc-feedback-grid").waitFor({ state: "attached" });
    await page.locator(".msc-feedback-score-badge").waitFor({ state: "attached" });
}
async function initial(page: any, mode: Mode, en: boolean, marker: string, response: string) {
  const problem = en ? `${marker}: Compare the two given quantities.` : `${marker}：比较题目中的两个已知量。`;
  if (mode === "explain") {
    await explainFeedback(page, en, problem);
    await queue(page, response); await send(page, mode, problem);
  } else {
    await queue(page, response);
    if (mode === "solve") { await page.locator(".msc-home-composer textarea").fill(problem); await page.locator(".msc-home-send").click(); }
    else await send(page, mode, problem);
  }
  await finished(page, marker); return saved(page, marker);
}

/** Select exact characters in the actual rendered DOM. Desktop core also uses genuine mouse drag. */
async function selectText(page: any, body: any, text: string, mouse = false) {
  if (!mouse) await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await body.scrollIntoViewIfNeeded();
  // The application uses CSS smooth scrolling, including the native scroll to
  // the Explain composer. Wait for the source to settle before selecting it.
  await body.evaluate((element: HTMLElement) => new Promise<void>(resolve => {
    let previous = "", stableFrames = 0;
    function frame() {
      const rect = element.getBoundingClientRect(), ancestors: string[] = [];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) ancestors.push(`${parent.scrollTop}:${parent.scrollLeft}`);
      const current = `${rect.left}:${rect.top}:${rect.width}:${rect.height}:${window.scrollX}:${window.scrollY}:${ancestors.join("/")}`;
      stableFrames = current === previous ? stableFrames + 1 : 0; previous = current;
      if (stableFrames >= 6) resolve(); else requestAnimationFrame(frame);
    }
    frame();
  }));
  const selected = await body.evaluate((element: HTMLElement, input: { text: string; mouse: boolean }) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    const all = nodes.map(node => node.data).join(""), start = all.indexOf(input.text);
    if (start < 0) throw new Error(`Visible fixture text missing: ${input.text}`);
    function boundary(offset: number, forward = false): [Text, number] {
      let consumed = 0;
      for (const node of nodes) {
        if (offset < consumed + node.length || (!forward && offset === consumed + node.length)) return [node, offset - consumed];
        consumed += node.length;
      }
      if (offset === consumed && nodes.length) return [nodes.at(-1)!, nodes.at(-1)!.length];
      throw new Error("Selection boundary missing");
    }
    const [first, from] = boundary(start, true), [last, to] = boundary(start + input.text.length);
    const range = document.createRange(); range.setStart(first, from); range.setEnd(last, to);
    if (!input.mouse) {
      const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
      return { text: selection.toString(), points: null };
    }
    const beginning = document.createRange(), ending = document.createRange();
    beginning.setStart(first, from); beginning.setEnd(first, Math.min(first.length, from + 1));
    ending.setStart(last, Math.max(0, to - 1)); ending.setEnd(last, to);
    const firstRect = beginning.getBoundingClientRect(), lastRect = ending.getBoundingClientRect();
    return { text: range.toString(), points: { x1: firstRect.left + .1, y1: firstRect.top + firstRect.height / 2,
      x2: lastRect.right - .1, y2: lastRect.top + lastRect.height / 2 } };
  }, { text, mouse });
  assert.equal(selected.text, text);
  if (selected.points) {
    await page.mouse.move(selected.points.x1, selected.points.y1); await page.mouse.down();
    await page.mouse.move(selected.points.x2, selected.points.y2, { steps: 12 }); await page.mouse.up();
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), text, "genuine desktop mouse selection must be exact");
  }
}
async function addSelection(page: any, body: any, text: string, mouse = false) {
  await selectText(page, body, text, mouse);
  await page.locator(".msc-reply-quote-selection-button").waitFor();
  if (page.viewportSize().width === 390) await page.locator(".msc-reply-quote-selection-button").tap({ timeout: 8_000 });
  else await page.locator(".msc-reply-quote-selection-button").click({ timeout: 8_000 });
  await page.locator(".msc-reply-quote-preview").waitFor();
  assert.equal(await page.locator(".msc-reply-quote-text").innerText(), text);
}
async function clearSelection(page: any) {
  await page.evaluate(() => { window.getSelection()?.removeAllRanges(); document.dispatchEvent(new Event("selectionchange")); });
}
async function accessibility(page: any, expected: { role: string; name?: string; text?: string }[]) {
  const session = await page.context().newCDPSession(page);
  try {
    const tree = await session.send("Accessibility.getFullAXTree"), byId = new Map<string, any>(tree.nodes.map((node: any) => [node.nodeId, node]));
    const textOf = (node: any, depth = 0): string => [node.name?.value || "", ...(depth > 8 ? [] : (node.childIds || []).map((id: string) => textOf(byId.get(id) || {}, depth + 1)))].join(" ");
    return expected.map(wanted => {
      const matching = tree.nodes.filter((node: any) => !node.ignored && node.role?.value === wanted.role
        && (wanted.name === undefined || node.name?.value === wanted.name)
        && (wanted.text === undefined || textOf(node).includes(wanted.text)));
      assert.ok(matching.length > 0, `AX role/name missing: ${JSON.stringify(wanted)}`);
      return { expected: wanted, matches: matching.map((node: any) => ({ role: node.role.value, name: node.name?.value || "", accessibleText: textOf(node).trim() })) };
    });
  } finally { await session.detach(); }
}
async function sentence(page: any, body: any, expected: string, en: boolean, keyboard = false) {
  const trigger = body.locator("xpath=..").locator(".msc-reply-quote-menu-trigger");
  if (keyboard) { await trigger.focus(); await page.keyboard.press("Enter"); }
  else await trigger.click();
  const item = page.getByRole("menuitem", { name: en ? "Quote a sentence" : "引用一句", exact: true });
  const menuAX = await accessibility(page, [{ role: "menu", name: en ? "Reply actions" : "回答操作" }, { role: "menuitem", name: en ? "Quote a sentence" : "引用一句" }]);
  if (keyboard) { await item.focus(); await page.keyboard.press("Enter"); } else await item.click();
  const dialog = page.locator(".msc-reply-quote-sentences[role=dialog]"); await dialog.waitFor();
  const target = dialog.getByRole("button", { name: expected, exact: true });
  const dialogAX = await accessibility(page, [{ role: "dialog", name: en ? "Choose a reply sentence" : "选择一句回答" }, { role: "button", name: expected }]);
  if (keyboard) { await target.focus(); await page.keyboard.press("Enter"); } else await target.click();
  await page.locator(".msc-reply-quote-preview").waitFor();
  assert.equal(await page.locator(".msc-reply-quote-text").innerText(), expected);
  await dialog.waitFor({ state: "detached" });
  return { menuAX, dialogAX };
}
function messageText(content: any): string {
  return typeof content === "string" ? content : (content || []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n");
}
function quotePayload(request: any, text: string, question: string, originalId: string, sessionId: string) {
  const value = messageText(request.messages.filter((m: any) => m.role === "user").at(-1)?.content);
  assert.equal(typeof value, "string");
  assert.ok(value.includes("</应用说明>"), "quote must use existing reference-data boundary");
  assert.ok(value.slice(value.lastIndexOf("</应用说明>") + "</应用说明>".length).includes(question), "question must remain outside quote data boundary");
  const encodedQuote = JSON.stringify(text).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
  assert.ok(value.includes(`"quotedText":${encodedQuote}`), "request must contain selected text exactly");
  assert.ok(value.includes('"source":"assistant"'));
  assert.ok(value.includes(`"sourceMessageId":${JSON.stringify(originalId)}`));
  assert.ok(value.includes(`"sourceSessionId":${JSON.stringify(sessionId)}`));
  return { requestMode: request.mode, content: value };
}
async function snapshot(page: any, name: string) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
  const visibleQuoteControls = () => {
    const quote = document.querySelector<HTMLElement>(".msc-reply-quote-preview");
    if (!quote) return true;
    const input = document.querySelector<HTMLElement>(".msc-followup-composer input, .msc-chat-composer textarea");
    const send = input?.closest(".msc-chat-composer")?.querySelector<HTMLElement>(".msc-chat-send");
    if (!input || !send) return false;
    return [quote, input, send].every(element => {
      const rect = element.getBoundingClientRect();
      if (!element.getClientRects().length || rect.width <= 0 || rect.height <= 0) return false;
      let left = 0, top = 0, right = innerWidth, bottom = innerHeight;
      let ancestor: HTMLElement | null = element;
      while (ancestor) {
        const style = getComputedStyle(ancestor);
        if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
        if (ancestor !== element) {
          const box = ancestor.getBoundingClientRect(), clipX = /^(hidden|clip|scroll|auto)$/.test(style.overflowX), clipY = /^(hidden|clip|scroll|auto)$/.test(style.overflowY);
          if (clipX) { left = Math.max(left, box.left + ancestor.clientLeft); right = Math.min(right, box.left + ancestor.clientLeft + ancestor.clientWidth); }
          if (clipY) { top = Math.max(top, box.top + ancestor.clientTop); bottom = Math.min(bottom, box.top + ancestor.clientTop + ancestor.clientHeight); }
        }
        ancestor = ancestor.parentElement;
      }
      return rect.left >= left - 1 && rect.top >= top - 1 && rect.right <= right + 1 && rect.bottom <= bottom + 1;
    });
  };
  await page.waitForFunction(visibleQuoteControls);
  await page.evaluate(() => new Promise<void>(resolve => {
    const quote = document.querySelector(".msc-reply-quote-preview"); if (!quote) { resolve(); return; }
    let previous = "", stable = 0;
    function frame() {
      const rect = quote!.getBoundingClientRect(), current = `${rect.left}:${rect.top}:${rect.width}:${rect.height}`;
      stable = current === previous ? stable + 1 : 0; previous = current;
      if (stable >= 6) resolve(); else requestAnimationFrame(frame);
    }
    frame();
  }));
  await page.waitForFunction(visibleQuoteControls);
  await page.screenshot({ path: `${output}/${name}.png`, fullPage: true });
}

async function core(config: Case, mode: Mode) {
  const en = config.locale === "en", key = `${config.width}-${config.theme}-${config.locale}-${mode}${config.reduced ? "-reduced" : ""}`;
  const { context, page, errors, external } = await setup(config, mode);
  const checks: string[] = [];
  const first = en ? "First compare the known and unknown quantities." : "先比较已知量和未知量。";
  const fragment = en ? "known and unknown quantities" : "已知量和未知量";
  const bold = en ? "Separate the known and unknown quantities." : "把已知量和未知量分开。";
  const marker = `Selected reply ${key}`;
  const response = `${first} ${en ? "Explain why this step works." : "再说明这一步为什么成立。"}\n\n${en ? "Separate the **known** and *unknown* quantities." : "把**已知量**和*未知量*分开。"}\n\n${en ? "The code" : "代码"} \`x = 2\` ${en ? "is visible here." : "在这里可见。"}\n\n${en ? "Keep the formula" : "保留公式"} $x^2+1$ ${en ? "for now." : "再继续。"}\n\n${en ? "This ordinary sentence beside the formula can be quoted." : "公式旁的普通句可以引用。"}\n\n🙂 ${en ? "A repeated sentence. A repeated sentence." : "重复的一句。重复的一句。"}\n\n${marker}`;
  const original = await initial(page, mode, en, marker, response);
  const originalAssistant = original.messages.find((message: any) => message.role === "assistant" && String(message.displayText).includes(marker));
  assert.ok(originalAssistant?.id);
  const body = page.locator("[data-reply-quote-body]").filter({ hasText: marker }); assert.equal(await body.count(), 1);
  const initialCount = await count(page), input = await composer(page, mode);
  const question = en ? "Why does this comparison work?" : "这个比较为什么成立？";
  await input.fill(question);
  await addSelection(page, body, fragment, config.width === 1280);
  assert.equal(await input.inputValue(), question); assert.equal(await input.evaluate((el: HTMLElement) => el === document.activeElement), true);
  assert.equal(await count(page), initialCount); checks.push("exact manual fragment, desktop real drag / mobile Range plus actual Chromium touch tap, draft preserved, focus, zero requests");
  assert.deepEqual(await rawHistory(page), [original], "choosing a quote must not write existing history");
  await page.locator(".msc-reply-quote-remove").focus(); await page.keyboard.press("Enter");
  await page.locator(".msc-reply-quote-preview").waitFor({ state: "detached" });
  assert.equal(await input.inputValue(), question); assert.equal(await input.evaluate((el: HTMLElement) => document.activeElement === el), true);
  assert.equal(await count(page), initialCount); checks.push("keyboard remove returns focus to question, preserving draft and history");

  await addSelection(page, body, bold);
  const reselectionTrace = await page.evaluate(() => ((window as any).selectedReplyTrace || []).slice(-8));
  assert.equal(await count(page), initialCount); await page.locator(".msc-reply-quote-remove").click();
  await addSelection(page, body, "x = 2");
  assert.equal(await page.locator(".msc-reply-quote-text").innerText(), "x = 2"); await page.locator(".msc-reply-quote-remove").click();
  checks.push("selection across bold/emphasis DOM nodes and code");

  await selectText(page, body, fragment); await page.locator(".msc-reply-quote-selection-button").waitFor();
  await clearSelection(page); await page.locator(".msc-reply-quote-selection-button").waitFor({ state: "detached" });
  await selectText(page, body, fragment); await page.locator(".msc-reply-quote-selection-button").waitFor(); await page.keyboard.press("Escape");
  await page.locator(".msc-reply-quote-selection-button").waitFor({ state: "detached" });
  checks.push("selection disappears and Escape clears contextual action");

  const katex = body.locator(".katex").first(); assert.equal(await katex.count(), 1);
  await katex.evaluate((el: HTMLElement) => { const range = document.createRange(); range.selectNodeContents(el);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event("selectionchange")); });
  await page.waitForTimeout(120);
  assert.equal(await page.locator(".msc-reply-quote-selection-button").count(), 0, "formula selection must be rejected");
  await clearSelection(page); checks.push("KaTeX selection rejected without false source text");

  const axEvidence = await sentence(page, body, first, en, true);
  assert.equal(await input.inputValue(), question); assert.equal(await count(page), initialCount);
  checks.push("whole sentence through one message ActionMenu, keyboard, focus and no request");
  await input.fill(""); assert.equal(await page.locator(".msc-chat-send").isDisabled(), true);
  await input.press("Enter"); assert.equal(await count(page), initialCount);
  await input.fill(question);
  const previewAX = await accessibility(page, [{ role: "button", name: en ? "Remove quote" : "移除引用" },
    { role: "status", text: en ? "Quote added. Type your question." : "已加入引用，请输入你的问题。" }]);
  const remove = page.locator(".msc-reply-quote-remove"); await remove.focus();
  let tabsToQuestion = 0;
  do { await page.keyboard.press("Tab"); tabsToQuestion++; }
  while (tabsToQuestion < 8 && !await input.evaluate((el: HTMLElement) => document.activeElement === el));
  assert.equal(await input.evaluate((el: HTMLElement) => document.activeElement === el), true, "Tab from quote remove must reach question input without trapping focus");
  checks.push("Chrome Accessibility tree records menu/dialog/sentence/remove/status roles and names; Tab reaches question");
  await input.evaluate((el: HTMLElement) => el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true })));
  assert.equal(await count(page), initialCount, "IME composing Enter must not send");
  if (mode !== "explain") { await input.press("Shift+Enter"); assert.equal(await count(page), initialCount); await input.fill(question); }
  checks.push("quote alone disabled, IME Enter and Shift+Enter do not send");
  const geometry = await page.evaluate(() => ({ viewport: innerWidth, height: innerHeight, documentWidth: document.documentElement.scrollWidth,
    theme: document.querySelector(".msc-app")?.getAttribute("data-theme"), sidebar: !!document.querySelector(".msc-desktop-sidebar")?.getClientRects().length,
    mobileMenu: !!document.querySelector(".msc-mobile-menu")?.getClientRects().length,
    removeHeight: document.querySelector(".msc-reply-quote-remove")?.getBoundingClientRect().height,
    reduced: matchMedia("(prefers-reduced-motion: reduce)").matches }));
  assert.ok(geometry.documentWidth <= config.width + 1, JSON.stringify(geometry)); assert.equal(geometry.height, config.height); assert.equal(geometry.theme, config.theme);
  assert.ok(config.width === 1280 ? geometry.sidebar : geometry.mobileMenu); assert.ok((geometry.removeHeight || 0) >= 44);
  await snapshot(page, `preview-${key}`); checks.push("full app shell, narrow layout, localized preview and 44px remove action");
  const tail = `${key} ${en ? "Synthetic answer complete." : "合成回答完成。"}`;
  await queue(page, tail); await page.locator(".msc-chat-send").click(); await finished(page, tail);
  assert.equal(await count(page), initialCount + 1);
  await page.locator(".msc-reply-quote-preview").waitFor({ state: "detached" });
  const request = await page.evaluate(() => (window as any).selectedReplyFixture.requests.at(-1));
  const payload = quotePayload(request, first, question, originalAssistant.id, original.localId || original.id); assert.equal(request.mode, mode);
  const final = await saved(page, tail); assert.deepEqual(final.messages.find((message: any) => message.id === originalAssistant.id), originalAssistant);
  const quotedUser = final.messages.filter((message: any) => message.role === "user").at(-1);
  assert.ok(String(quotedUser.displayText).includes(first) && String(quotedUser.displayText).includes(question));
  assert.doesNotMatch(quotedUser.displayText, /<\/?应用说明>|sourceSessionId|sourceMessageId|quotedText|node-eval/);
  await snapshot(page, `sent-${key}`); checks.push("single explicit send, correct live source IDs, safe request boundary, readable persistence, original assistant unchanged");

  await page.goto(url(config, "history")); await page.locator(".msc-history-card-open").first().click(); await finished(page, tail);
  assert.equal(await count(page), 0, "history reopening must not call model");
  assert.deepEqual((await saved(page, tail)).messages.find((message: any) => message.id === originalAssistant.id), originalAssistant);
  const afterHistory = `${key} restored context complete`;
  await queue(page, afterHistory); await send(page, mode, en ? "Continue using the earlier question." : "继续上一轮的问题。"); await finished(page, afterHistory);
  const restoredRequest = await page.evaluate(() => (window as any).selectedReplyFixture.requests.at(-1));
  assert.ok(JSON.stringify(restoredRequest.messages).includes("quotedText")); assert.ok(JSON.stringify(restoredRequest.messages).includes(first));
  checks.push("real IDB/history reopen zero model calls and restored quote context");
  assert.deepEqual(errors, []); assert.deepEqual(external, []);
  assert.deepEqual(await page.evaluate(() => (window as any).selectedReplyFixture.unmocked), []);
  assert.deepEqual(await page.evaluate(() => (window as any).selectedReplyFixture.leaks), []);
  assert.deepEqual(await page.evaluate(() => (window as any).selectedReplyFixture.metadataLeaks), []);
  results.push({ key, mode, pass: true, geometry, checks, requestMode: payload.requestMode, sourceSessionId: original.localId || original.id,
    sourceMessageId: originalAssistant.id, savedMessageCount: final.messages.length, reselectionTrace,
    axEvidence: { ...axEvidence, previewAX, tabsToQuestion }, errors, external });
  console.log(JSON.stringify({ key, pass: true, checks: checks.length })); await context.close();
}

async function offCase() {
  const config = { width: 1280, height: 900, theme: "day", locale: "zh" }, { context, page, errors, external } = await setup(config, "chat");
  const marker = "Feature disabled synthetic answer";
  await initial(page, "chat", false, marker, `关闭功能时保持原有回答。\n${marker}`);
  assert.equal(await page.locator("[data-reply-quote-body], .msc-reply-quote-menu-trigger, .msc-reply-quote-selection-button").count(), 0);
  const oldRequests = await count(page), body = page.locator("[data-study-message-id]").filter({ hasText: marker });
  await selectText(page, body, "保持原有回答"); await page.waitForTimeout(120);
  assert.equal(await page.locator(".msc-reply-quote-selection-button").count(), 0); assert.equal(await count(page), oldRequests);
  assert.deepEqual(errors, []); assert.deepEqual(external, []); await snapshot(page, "off-1280-day-zh-chat");
  results.push({ key: "off-1280-day-zh-chat", pass: true, checks: ["flag off has no entry or selection listener side effects", "ordinary old response unchanged"], errors, external });
  await context.close();
}

async function lifecycle(mode: Mode) {
  const config = { width: 1280, height: 900, theme: "day", locale: "zh" }, key = `lifecycle-${mode}`;
  const { context, page, errors, external } = await setup(config, mode), checks: string[] = [];
  const selected = "这一句可以独立引用。", marker = `Lifecycle ${mode} source`;
  const original = await initial(page, mode, false, marker, `${selected} 下一句用于核对来源。\n${marker}`);
  const source = original.messages.find((m: any) => m.role === "assistant" && String(m.displayText).includes(marker));
  const body = page.locator("[data-reply-quote-body]").filter({ hasText: marker });
  const before = await count(page), input = await composer(page, mode);

  await selectText(page, body, selected, true); await page.locator(".msc-reply-quote-selection-button").waitFor();
  await page.keyboard.press("Control+c");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), selected, "native clipboard must retain the selected passage");
  assert.equal(await page.locator(".msc-reply-quote-preview").count(), 0); assert.equal(await count(page), before);
  const prevented = await body.evaluate((el: HTMLElement) => {
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true }); el.dispatchEvent(event); return event.defaultPrevented;
  });
  assert.equal(prevented, false); checks.push("native desktop Ctrl+C exact, no quote/request side effect, contextmenu not prevented");

  await selectText(page, body, selected); await page.locator(".msc-reply-quote-selection-button").waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("scroll")));
  await page.locator(".msc-reply-quote-selection-button").waitFor({ state: "detached" });
  await selectText(page, body, selected); await page.locator(".msc-reply-quote-selection-button").waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await page.locator(".msc-reply-quote-selection-button").waitFor({ state: "detached" });
  await selectText(page, body, selected); await page.locator(".msc-reply-quote-selection-button").waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.locator(".msc-reply-quote-selection-button").waitFor({ state: "detached" });
  await page.evaluate(() => { delete (document as unknown as { visibilityState?: string }).visibilityState; document.dispatchEvent(new Event("visibilitychange")); });
  checks.push("controlled scroll/resize/background events clear unconfirmed selection (not native phone lifecycle)");

  await addSelection(page, body, selected);
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(await page.locator(".msc-reply-quote-text").innerText(), selected);
  await page.evaluate(() => { delete (document as unknown as { visibilityState?: string }).visibilityState; document.dispatchEvent(new Event("visibilitychange")); });
  assert.equal(await count(page), before); checks.push("confirmed snapshot survives controlled background/return without request");
  const question = "针对引用，请解释原因。";
  await queue(page, "流式回答仍在生成。", { holdAfter: 8 }); await send(page, mode, question);
  await page.waitForFunction(() => (window as any).selectedReplyFixture.held);
  await selectText(page, body, selected); await page.waitForTimeout(100);
  assert.equal(await page.locator(".msc-reply-quote-selection-button").count(), 0);
  const originalRequest = await page.evaluate(() => (window as any).selectedReplyFixture.requests.at(-1));
  quotePayload(originalRequest, selected, question, source.id, original.localId || original.id);
  await page.locator(".msc-chat-send").click(); await page.locator(".msc-confirm-dialog .msc-btn-primary").click();
  await page.waitForFunction(() => (window as any).selectedReplyFixture.cancels === 1);
  await page.waitForFunction(() => !["停止", "Stop"].includes(document.querySelector(".msc-chat-send")?.getAttribute("aria-label") || ""));
  const stopped = await saved(page, marker), usersAfterStop = stopped.messages.filter((m: any) => m.role === "user");
  assert.equal(usersAfterStop.filter((m: any) => String(m.displayText).includes("引用回答")).length, 1);
  checks.push("busy stream blocks quote creation, stop aborts and quote user is persisted once");
  if (mode !== "explain") {
    const tail = `Retried ${mode} quote complete`;
    await queue(page, tail); await page.locator(".msc-ai-error button").click(); await finished(page, tail);
    const retried = await saved(page, tail), retryRequest = await page.evaluate(() => (window as any).selectedReplyFixture.requests.at(-1));
    assert.equal(retried.messages.filter((m: any) => m.role === "user").length, usersAfterStop.length);
    const lastUser = retryRequest.messages.filter((m: any) => m.role === "user").at(-1);
    assert.equal((messageText(lastUser.content).match(/"quotedText"/g) || []).length, 1);
    assert.equal((messageText(lastUser.content).match(/针对引用，请解释原因。/g) || []).length, 1);
    checks.push("actual stop retry retains one quote/question and creates no duplicate user");
  }
  const currentBody = page.locator("[data-reply-quote-body]").filter({ hasText: marker });
  if (mode !== "explain") {
    await addSelection(page, currentBody, selected);
    await page.locator('.msc-chat-composer input[type="file"]').setInputFiles({ name: "synthetic.png", mimeType: "image/png",
      buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5N8AAAAASUVORK5CYII=", "base64") });
    await page.locator(".msc-chat-composer .msc-image-preview-item").waitFor();
    const imageCount = await count(page); await input.fill(""); assert.equal(await page.locator(".msc-chat-send").isDisabled(), true);
    assert.equal(await count(page), imageCount); checks.push("synthetic image plus quote still requires a typed question, zero requests");
    const imageQuestion = "请结合这张合成图片解释引用。", imageTail = `Synthetic image quote ${mode} complete`;
    await queue(page, imageTail); await send(page, mode, imageQuestion); await finished(page, imageTail);
    const imageRequest = await page.evaluate(() => (window as any).selectedReplyFixture.requests.at(-1));
    quotePayload(imageRequest, selected, imageQuestion, source.id, original.localId || original.id);
    assert.ok(imageRequest.jobId && imageRequest.messages.some((m: any) => Array.isArray(m.content) && m.content.some((part: any) => part.type === "image")), "real submit/status client channel must preserve quote and synthetic image");
    checks.push("actual image submit/status client path carries quote, question, source and synthetic PNG");
  }
  await addSelection(page, currentBody, selected); await input.fill("不要带到其他账号");
  const accountCount = await count(page);
  await page.evaluate(() => (window as any).switchFixtureOwner("selected-reply-other-owner"));
  await page.locator(".msc-reply-quote-preview").waitFor({ state: "detached" });
  assert.equal(await page.locator(".msc-reply-quote-selection-button").count(), 0); assert.equal(await count(page), accountCount);
  await page.evaluate(() => (window as any).switchFixtureOwner("notebooks-local-acceptance"));
  assert.equal(await page.locator(".msc-reply-quote-preview").count(), 0);
  checks.push("auth listener account switch clears quote/candidate and returning cannot revive quote");
  assert.deepEqual(errors, []); assert.deepEqual(external, []);
  assert.deepEqual(await page.evaluate(() => (window as any).selectedReplyFixture.unmocked), []);
  results.push({ key, mode, pass: true, checks, errors, external, lifecycleScope: "Controlled visibilitychange/scroll/resize; real SSE/cancel/auth listeners/desktop clipboard" });
  console.log(JSON.stringify({ key, pass: true, checks: checks.length })); await context.close();
}

async function initialFeedbackCase() {
  const config = { width: 390, height: 844, theme: "day", locale: "zh" }, key = "initial-feedback-390-day-zh-explain";
  const { context, page, errors, external } = await setup(config, "explain"), checks: string[] = [];
  await explainFeedback(page, false, "初次讲题反馈引用验收：比较题目中的已知量。");
  const details = page.locator("details.paper-explain-feedback-details");
  if (await details.count() && !await details.evaluate((el: HTMLDetailsElement) => el.open)) await details.locator("summary").click();
  const quote = "你找到了已知量。", correct = page.locator(".msc-feedback-grid [data-reply-quote-body]").filter({ hasText: quote });
  assert.equal(await correct.count(), 1);
  assert.equal(await page.locator(".msc-reply-quote-menu-trigger").count(), 1, "initial structured feedback must have one unified message action menu");
  const original = await saved(page, quote), source = original.messages.find((m: any) => m.role === "assistant");
  const before = await count(page); await addSelection(page, correct, quote);
  const input = await composer(page, "explain"); assert.equal(await input.evaluate((el: HTMLElement) => document.activeElement === el), true);
  assert.equal(await count(page), before); await snapshot(page, `preview-${key}`);
  checks.push("initial structured correct feedback quote opens/focuses followup and does not send");
  await page.locator(".msc-reply-quote-remove").click();
  const missed = page.locator(".msc-feedback-grid [data-reply-quote-body]").filter({ hasText: "解释下一步。" });
  const firstId = await correct.getAttribute("data-reply-quote-body"); assert.equal(await missed.getAttribute("data-reply-quote-body"), firstId);
  const firstHandle = await correct.elementHandle(), secondHandle = await missed.elementHandle();
  await page.evaluate(({ first, second }: { first: HTMLElement; second: HTMLElement }) => {
    const from = document.createTreeWalker(first, NodeFilter.SHOW_TEXT).nextNode()!, to = document.createTreeWalker(second, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange(); range.setStart(from, 0); range.setEnd(to, to.textContent!.length);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event("selectionchange"));
  }, { first: firstHandle, second: secondHandle });
  await page.waitForTimeout(120); assert.equal(await page.locator(".msc-reply-quote-selection-button").count(), 0); assert.equal(await count(page), before);
  await clearSelection(page); checks.push("cross-feedback-card selection rejected despite sharing one assistant message ID");
  const comment = page.locator("[data-reply-quote-body]").filter({ hasText: "解释这个比较。" });
  await addSelection(page, comment, "解释这个比较。"); assert.equal(await count(page), before);
  await page.locator(".msc-reply-quote-remove").click(); checks.push("initial annotation comment selection is supported without student source text");
  await page.locator(".msc-reply-quote-menu-trigger").click(); await page.getByRole("menuitem", { name: "引用一句", exact: true }).click();
  const dialog = page.locator(".msc-reply-quote-sentences[role=dialog]"); await dialog.waitFor();
  const candidates = await dialog.locator(".msc-reply-quote-sentence").allTextContents();
  for (const text of [quote, "解释这个比较。", "说明这个比较为什么成立。"]) assert.ok(candidates.includes(text), `initial unified choices missing ${text}`);
  assert.ok(candidates.every((text: string) => !(text.includes(quote) && text.includes("解释下一步。"))), "unified menu must not manufacture a sentence by joining feedback cards");
  await snapshot(page, `sentences-${key}`);
  await dialog.getByRole("button", { name: quote, exact: true }).click(); await page.locator(".msc-reply-quote-preview").waitFor();
  assert.equal(await page.locator(".msc-reply-quote-text").innerText(), quote); assert.equal(await count(page), before);
  checks.push("one unified initial-feedback menu aggregates correct/next/comment complete sentences without cross-card concatenation");
  const question = "这条反馈具体指什么？", tail = "初次反馈引用追问合成完成。";
  await queue(page, tail); await send(page, "explain", question); await finished(page, tail);
  const request = await page.evaluate(() => (window as any).selectedReplyFixture.requests.at(-1));
  quotePayload(request, quote, question, source.id, original.localId || original.id);
  const final = await saved(page, tail); assert.deepEqual(final.messages.find((m: any) => m.id === source.id), source);
  checks.push("initial feedback actual source ID/session and immutable original assistant persisted");
  assert.deepEqual(errors, []); assert.deepEqual(external, []); assert.deepEqual(await page.evaluate(() => (window as any).selectedReplyFixture.unmocked), []);
  results.push({ key, mode: "explain", pass: true, checks, errors, external });
  console.log(JSON.stringify({ key, pass: true, checks: checks.length })); await context.close();
}

async function boundaries() {
  const config = { width: 390, height: 844, theme: "night", locale: "en" }, key = "boundaries-390-night-en-chat";
  const { context, page, errors, external } = await setup(config, "chat"), checks: string[] = [];
  const marker = "Boundary reply complete", long = "a".repeat(2001);
  const diagram = { schemaVersion: 1, type: "plot", title: "Given line", alt: "The given line y equals x.", x: [0, 2], y: [0, 2],
    axes: { x: "x", y: "y" }, fns: [{ expr: "x", label: "Given relation", role: "given" }] };
  await initial(page, "chat", true, marker, `Ordinary text remains selectable.\n\n1. List entry one.\n2. List entry two.\n\n${long}\n\nFormula $x^2+1$ remains outside supported selections.\n\n<diagram>${JSON.stringify(diagram)}</diagram>\n${marker}`);
  const body = page.locator("[data-reply-quote-body]").filter({ hasText: marker }), before = await count(page);
  await addSelection(page, body, "List entry one."); await page.locator(".msc-reply-quote-remove").click();
  checks.push("visible list item text can be quoted");
  await selectText(page, body, long); await page.waitForTimeout(120);
  assert.equal(await page.locator(".msc-reply-quote-selection-button").count(), 0);
  assert.ok((await page.locator(".msc-reply-quote-status").innerText()).includes("2000"));
  assert.equal(await page.locator(".msc-reply-quote-preview").count(), 0); await clearSelection(page);
  checks.push("2001 UTF-16 selection rejected with localized limit and no silent truncation");
  const graph = body.locator(".msc-diagram"); await graph.waitFor();
  await graph.evaluate((el: HTMLElement) => { const range = document.createRange(); range.selectNodeContents(el);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event("selectionchange")); });
  await page.waitForTimeout(120); assert.equal(await page.locator(".msc-reply-quote-selection-button").count(), 0); await clearSelection(page);
  checks.push("graph/SVG selection rejected");
  const region = body.locator("xpath=.."); await region.locator(".msc-reply-quote-menu-trigger").click();
  await page.getByRole("menuitem", { name: "Quote a sentence", exact: true }).click();
  const dialog = page.locator(".msc-reply-quote-sentences[role=dialog]"); await dialog.waitFor();
  const choices = await dialog.locator(".msc-reply-quote-sentence").allTextContents();
  assert.ok(!choices.some((text: string) => text.includes("Formula") || text.includes(long)), "formula-bearing and over-limit sentences must not manufacture truncated choices");
  await page.keyboard.press("Escape"); await dialog.waitFor({ state: "detached" });
  assert.equal(await region.locator(".msc-reply-quote-menu-trigger").evaluate((el: HTMLElement) => document.activeElement === el), true);
  checks.push("whole-sentence menu excludes formula/over-limit sentence, Escape restores trigger focus");
  const tail = "Second distinct reply complete"; await queue(page, tail); await send(page, "chat", "Create a second reply for boundary testing."); await finished(page, tail);
  const next = page.locator("[data-reply-quote-body]").filter({ hasText: tail });
  const firstHandle = await body.elementHandle(), nextHandle = await next.elementHandle();
  await page.evaluate(({ first, second }: { first: HTMLElement; second: HTMLElement }) => {
    const from = document.createTreeWalker(first, NodeFilter.SHOW_TEXT).nextNode()!, to = document.createTreeWalker(second, NodeFilter.SHOW_TEXT).nextNode()!;
    const range = document.createRange(); range.setStart(from, 0); range.setEnd(to, to.textContent!.length);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); document.dispatchEvent(new Event("selectionchange"));
  }, { first: firstHandle, second: nextHandle });
  await page.waitForTimeout(120); assert.equal(await page.locator(".msc-reply-quote-selection-button").count(), 0);
  assert.equal(await page.locator(".msc-reply-quote-preview").count(), 0); assert.equal(await count(page), before + 1);
  await clearSelection(page); checks.push("cross-message selection rejected without adding quote or model call");
  await snapshot(page, key); assert.deepEqual(errors, []); assert.deepEqual(external, []);
  assert.deepEqual(await page.evaluate(() => (window as any).selectedReplyFixture.unmocked), []);
  results.push({ key, mode: "chat", pass: true, checks, errors, external, selectionScope: "Mobile viewport using browser Range, not native long press" });
  console.log(JSON.stringify({ key, pass: true, checks: checks.length })); await context.close();
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking"] });
  server = await createSelectedReplyAppServer(false); await server.listen(); await offCase(); await server.close();
  server = await createSelectedReplyAppServer(true); await server.listen();
  for (const width of (smoke ? [smokeWidth] : [1280, 390])) for (const theme of (smoke ? [smokeTheme] : ["day", "night"])) for (const locale of (smoke ? [smokeLocale] : ["zh", "en"])) {
    for (const mode of (["solve", "chat", "explain"] as Mode[]).filter(mode => !smokeMode || mode === smokeMode)) await core({ width, height: width === 390 ? 844 : 900, theme, locale }, mode);
  }
  for (const mode of (["solve", "chat", "explain"] as Mode[]).filter(mode => !smokeMode || mode === smokeMode)) await lifecycle(mode);
  await initialFeedbackCase();
  await boundaries();
  if (!smoke) await core({ width: 390, height: 844, theme: "night", locale: "en", reduced: true }, "chat");
  if (!smoke) for (const [path, hash] of Object.entries(sourceHashes)) assert.equal(createHash("sha256").update(await readFile(path)).digest("hex"), hash, `accepted source drifted: ${path}`);
  await writeFile(`${output}/browser-results.json`, JSON.stringify({ started, completed: new Date().toISOString(), revision,
    sourceHashes, sourceUnchanged: !smoke, chromium: browser.version(), smoke,
    source: "Actual cloud Chromium, real full application; synthetic identity/API/SSE only", results,
    limitations: ["390 emulation/Range is not actual iOS/iPadOS/Android native long press, handles, context menu or keyboard",
      "Browser semantics/keyboard checks do not certify VoiceOver/TalkBack", "No paid model, production P4/queue, deployment or database operation"] }, null, 2));
} catch (error) {
  if (activePage && !activePage.isClosed()) await activePage.screenshot({ path: `${output}/failure.png`, fullPage: true }).catch(() => {});
  const diagnostic = activePage && !activePage.isClosed() ? await activePage.evaluate(() => {
    const element = document.querySelector("[data-study-message-id]") as any;
    let fiber = element?.[Object.keys(element || {}).find(key => key.startsWith("__reactFiber")) || ""];
    const contexts: any[] = [];
    for (let i = 0; fiber && i < 60; i++, fiber = fiber.return) {
      const value = fiber.memoizedProps?.value;
      if (value?.registerBody && value?.getSource) contexts.push({ enabled: value.enabled, busy: value.busy, identityKey: value.identityKey,
        source: value.getSource(element?.getAttribute("data-study-message-id") || "") });
    }
    return { text: document.body.innerText, contexts, html: document.querySelector(".msc-session-page")?.outerHTML, trace: (window as any).selectedReplyTrace,
      geometry: Object.fromEntries([".msc-reply-quote-preview", ".msc-followup-composer input", ".msc-chat-composer textarea", ".msc-feedback-scroll"].map(selector => {
        const element = document.querySelector<HTMLElement>(selector), rect = element?.getBoundingClientRect();
        return [selector, rect ? { left: rect.left, top: rect.top, bottom: rect.bottom, right: rect.right, height: rect.height,
          scrollTop: element?.scrollTop, scrollHeight: element?.scrollHeight, clientHeight: element?.clientHeight } : null];
      })),
      requestCount: (window as any).selectedReplyFixture?.requests.length };
  }).catch(() => null) : null;
  await writeFile(`${output}/failure.json`, JSON.stringify({ started, revision, sourceHashes, error: String(error), stack: (error as Error).stack,
    results, diagnostic, errors: activeErrors, external: activeExternal }, null, 2));
  throw error;
} finally { await browser?.close(); await server?.close(); }
