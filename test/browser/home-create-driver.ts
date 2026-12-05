/** S9 主页左栏精简、「+」创建菜单的截图驱动。完整应用 + 本地合成后端（teammates-app-server.ts），不调真实模型、不访问外网。
 * 输出：STUDYWAM_HOME_CREATE_OUTPUT（默认在 scratchpad 下 home-create-shots/），含 results.json。 */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";

const require = createRequire("/opt/node-tools/noop.js");
const { chromium } = process.env.STUDYWAM_PLAYWRIGHT_PATH ? await import(process.env.STUDYWAM_PLAYWRIGHT_PATH) : require("playwright");
const output = process.env.STUDYWAM_HOME_CREATE_OUTPUT || "/tmp/claude-0/-home-user-studywam/95c68662-32ae-5b3d-a98d-c6fab59a76b6/scratchpad/home-create-shots";
await mkdir(output, { recursive: true });
const fixture = await createTeammatesAppServer(); await fixture.server.listen();
const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true, args: ["--no-sandbox"] });
const backend = async (name: string, body?: unknown) => { const r = await fetch(`${TEAMMATES_ORIGIN}/__background/${name}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }); if (!r.ok) throw new Error(`${name} ${r.status}`); return r.json() as Promise<any>; };

type Result = { scene: string; files: string[]; width: number; theme: string; status: "pass" | "fail" | "not-covered"; measures: Record<string, unknown>; failures: string[]; notes: string[] };
const results: Result[] = []; const pageErrors: string[] = [];
let page: any; let counter = 0;

async function fresh(width: number, theme: string, extra = "") {
  await backend("reset", {});
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 800 }, deviceScaleFactor: width === 390 ? 2 : 1, reducedMotion: "reduce", serviceWorkers: "block" });
  page = await context.newPage(); page.setDefaultTimeout(30_000);
  page.on("pageerror", (error: Error) => pageErrors.push(`${width}/${theme}: ${error.message}`));
  await context.route("**/*", async (route: any) => { const url = route.request().url(); if (url.startsWith(TEAMMATES_ORIGIN) || /^(data|blob):/.test(url)) await route.continue(); else await route.abort(); });
  await page.goto(`${TEAMMATES_ORIGIN}/?theme=${theme}&locale=zh${extra}`); await page.locator(".msc-app").waitFor({ timeout: 90_000 });
  await page.locator(".msc-mates-row").first().waitFor();
  await page.waitForTimeout(600);
  return context;
}
const home = () => page.locator(".msc-home-page");
const wide = (w: number) => w >= 1024;
function scene(name: string, width: number, theme: string) {
  const r: Result = { scene: name, width, theme, status: "pass", measures: {}, failures: [], notes: [], files: [] };
  results.push(r);
  const check = (ok: boolean, message: string) => { if (!ok) { r.failures.push(message); r.status = "fail"; } };
  const shot = async (label: string) => { await page.waitForTimeout(400); const file = `${output}/${String(++counter).padStart(2, "0")}-${label}-${width}-${theme}.png`; await page.screenshot({ path: file }); r.files.push(file); };
  return { r, check, shot };
}
async function guarded(name: string, width: number, theme: string, body: (s: ReturnType<typeof scene>) => Promise<void>) {
  const s = scene(name, width, theme);
  try { await body(s); } catch (error) { s.r.status = "fail"; s.r.failures.push(`exception: ${String((error as Error).message).split("\n")[0]}`); try { await page.screenshot({ path: `${output}/debug-${name.replace(/\W+/g, "_")}-${width}-${theme}.png` }); } catch { /* ignore */ } }
  console.log(`${s.r.status.toUpperCase()} ${name} ${width}/${theme} ${JSON.stringify(s.r.measures)} ${s.r.failures.join(" | ")}`);
}
async function openTeacher(width: number) {
  if (!wide(width) && await home().getAttribute("data-view") === "list") await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "老师" }) }).first().click();
  await page.waitForTimeout(400);
}
async function say(text: string, reply: string) {
  await backend("scenario", { text: reply });
  await page.locator(".msc-home-teacher .msc-composer-input:visible, .msc-home-teacher .msc-home-composer-input:visible").first().fill(text);
  await page.locator(".msc-home-teacher .msc-chat-send:visible, .msc-home-teacher .msc-home-send:visible").first().click();
  await page.locator(".msc-home-teacher", { hasText: reply }).first().waitFor({ timeout: 40_000 });
  await page.waitForFunction(() => !document.querySelector(".msc-home-teacher .msc-chat-send[aria-label*='停止'], .msc-home-teacher [aria-busy='true']"), null, { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(500);
}
async function twoTurns() { for (let i = 1; i <= 2; i++) await say(`问题 ${i}：请讲一下第 ${i} 步`, `回答 ${i}：第 ${i} 步先写出已知条件，再检查等式。`); }
const visibleText = (text: string) => page.evaluate((t: string) => {
  const vis = (e: Element) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden"; };
  return [...document.querySelectorAll(".msc-mates-page *")].some(e => e.children.length === 0 && (e.textContent || "").includes(t) && vis(e));
}, text);
const box = (sel: string) => page.evaluate((s: string) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; }, sel);
const MENU = ["添加队友", "新建群聊", "新建 / 加入房间"];
async function menuItems(): Promise<string[]> { return page.locator(".msc-action-menu [role=menuitem]").allInnerTexts().then((a: string[]) => a.map(t => t.trim())); }

/** Scenario 1: wide, two teacher turns. */
async function wideLayout(theme: string) {
  await fresh(1280, theme);
  await guarded("wide-teacher-left-column", 1280, theme, async ({ r, check, shot }) => {
    await twoTurns();
    const exits = await page.locator(".msc-home-teacher .msc-session-back.is-exit:visible, .msc-home-teacher button:visible", { hasText: /^退出$/ }).count();
    r.measures.exitCount = exits; check(exits === 0, `teacher pane shows ${exits} 退出`);
    const m = await page.evaluate(() => {
      const t = document.querySelector(".msc-home-teacher .msc-session-header") as HTMLElement | null;
      const first = document.querySelector(".msc-home-teacher [class*='msc-line-'], .msc-home-teacher .msc-student-enter, .msc-home-teacher .msc-conversation-scroll [class*='bubble']") as HTMLElement | null;
      if (!t) return null; const tr = t.getBoundingClientRect(); let gap: number | null = null, firstTop: number | null = null;
      if (first) { /* S7 bubbles: measure the first bubble's box, not the text inside its padding. */ firstTop = first.getBoundingClientRect().top; gap = Math.round(firstTop - tr.bottom); }
      const scroll = document.querySelector(".msc-home-teacher .msc-conversation-scroll") as HTMLElement | null;
      return { titleHeight: Math.round(tr.height), titleBottom: Math.round(tr.bottom), titleTop: Math.round(tr.top), gapToFirstLine: gap, firstLineTop: firstTop === null ? null : Math.round(firstTop), scrollTop: scroll ? Math.round(scroll.getBoundingClientRect().top) : null, firstClass: first ? String(first.className).slice(0, 60) : null };
    });
    r.measures.title = m; check(!!m, "no .msc-home-teacher .msc-session-header");
    if (m) { check(m.titleHeight <= 48, `title row height ${m.titleHeight} > 48`); check(m.gapToFirstLine !== null && m.gapToFirstLine <= 12, `gap title->first line ${m.gapToFirstLine} > 12`); }
    for (const t of ["先添加队友", "队友是陪你练习", "还没有联机房间", "添加第一位队友"]) { const v = await visibleText(t); r.measures[`text:${t}`] = v; check(!v, `explanatory text visible: ${t}`); }
    const adds = await page.evaluate(() => [".msc-mates-new-group", ".msc-mates-new-mate", ".msc-rooms-new"].map(s => { const e = document.querySelector(s) as HTMLElement | null; if (!e) return { s, found: false }; const r = e.getBoundingClientRect(); return { s, found: true, w: Math.round(r.width), h: Math.round(r.height), visible: r.width > 1 }; }));
    r.measures.sectionPlus = adds;
    for (const a of adds as any[]) check(a.found && a.visible && a.w >= 44 && a.h >= 44, `section + ${a.s}: ${JSON.stringify(a)}`);
    r.measures.sectionHeads = await page.locator(".msc-mates-section-head").allInnerTexts();
    await shot("teacher-two-turns");
  });
}

/** Scenario 2: wide "+" menu. */
async function widePlus(theme: string) {
  await fresh(1280, theme);
  await guarded("wide-plus-menu", 1280, theme, async ({ r, check, shot }) => {
    const plus = page.locator(".msc-mobile-new"); await plus.waitFor({ state: "visible" });
    r.measures.plusLabel = await plus.getAttribute("aria-label");
    await plus.click(); await page.locator(".msc-action-menu").waitFor();
    const items = await menuItems(); r.measures.items = items;
    check(MENU.every(t => items.some(i => i.includes(t))) && items.length === 3, `menu items ${JSON.stringify(items)}`);
    const pb = await box(".msc-mobile-new"), mb = await box(".msc-action-menu"); r.measures.plusBox = pb; r.measures.menuBox = mb;
    if (pb && mb) { const dx = Math.min(Math.abs(mb.l - pb.l), Math.abs(mb.r - pb.r), Math.abs((mb.l + mb.r) / 2 - (pb.l + pb.r) / 2)); const dy = mb.t - pb.b; r.measures.menuNearButton = { dx: +dx.toFixed(1), dyBelowButton: +dy.toFixed(1) }; check(dy >= -4 && dy <= 80 && dx <= 160, `menu not near + button: dx ${dx} dy ${dy}`); }
    await shot("plus-menu");
    await page.locator(".msc-action-menu [role=menuitem]", { hasText: "添加队友" }).click();
    await page.locator("#mate-new-name").waitFor();
    r.measures.addPaneOpen = true; check(await page.locator(".msc-mates-add-form").isVisible(), "add pane not visible");
    await shot("add-mate-pane");
  });
}

/** Scenario 3 + 4: phone. */
async function phone(theme: string) {
  await fresh(390, theme);
  await guarded("phone-list-plus-menu", 390, theme, async ({ r, check, shot }) => {
    r.measures.view = await home().getAttribute("data-view"); check(r.measures.view === "list", `view ${r.measures.view}`);
    const plus = page.locator(".msc-mobile-new"); await plus.click(); await page.locator(".msc-action-menu").waitFor();
    const items = await menuItems(); r.measures.items = items;
    check(MENU.every(t => items.some(i => i.includes(t))) && items.length === 3, `menu items ${JSON.stringify(items)}`);
    const mb = await box(".msc-action-menu"); r.measures.menuBox = mb;
    if (mb) { r.measures.menuAtBottom = mb.b > 844 * 0.7; check(mb.b > 844 * 0.7, `menu not a bottom sheet: bottom ${mb.b}`); }
    await shot("plus-menu-bottom-sheet");
    const before = await page.evaluate(() => history.length);
    await page.locator(".msc-action-menu [role=menuitem]", { hasText: "添加队友" }).click();
    await page.locator("#mate-new-name").waitFor(); await shot("add-mate-pane");
    r.measures.viewAfterOpen = await home().getAttribute("data-view"); check(r.measures.viewAfterOpen === "pane", `view after open ${r.measures.viewAfterOpen}`);
    await page.goBack(); await page.waitForTimeout(500);
    r.measures.viewAfterBack = await home().getAttribute("data-view"); r.measures.historyLen = [before, await page.evaluate(() => history.length)];
    check(r.measures.viewAfterBack === "list", `goBack left view ${r.measures.viewAfterBack}`);
    check(new URL(page.url()).origin === TEAMMATES_ORIGIN, "left app after goBack");
    await shot("after-back-list");
    const sec = await page.evaluate(() => [...document.querySelectorAll(".msc-mates-section-add")].map(e => { const r = e.getBoundingClientRect(); const h = e.closest(".msc-mates-section-head")!.querySelector("h2")!.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), centerDy: +((r.top + r.height / 2) - (h.top + h.height / 2)).toFixed(1) }; }));
    r.measures.sectionPlus = sec; for (const s of sec as any[]) { check(s.w >= 44 && s.h >= 44, `phone section + ${JSON.stringify(s)}`); check(Math.abs(s.centerDy) <= 3, `section + not aligned with title: ${s.centerDy}`); }
  });
  await guarded("phone-teacher-plus-new-topic", 390, theme, async ({ r, check, shot }) => {
    await openTeacher(390); await twoTurns();
    const plus = page.locator(".msc-mobile-new"); r.measures.plusLabel = await plus.getAttribute("aria-label"); check(r.measures.plusLabel === "换个话题", `plus label ${r.measures.plusLabel}`);
    const hdr = () => page.evaluate(() => [...document.querySelectorAll(".msc-app button")].filter(b => { const r = b.getBoundingClientRect(); return r.width > 1 && r.top < 90; }).map(b => `${b.getAttribute("aria-label") || b.textContent?.trim()}@${b.className.toString().split(" ").slice(0, 2).join(".")}`));
    r.measures.headerButtonsBefore = await hdr();
    // the teacher "…" menu first
    await page.locator('.msc-app button[aria-label$="的更多操作"]:visible').first().click(); await page.locator(".msc-action-menu").waitFor();
    const items = await menuItems(); r.measures.moreItems = items;
    check(items.some(i => i.includes("换个话题")), `... menu lacks 换个话题: ${JSON.stringify(items)}`);
    await shot("teacher-more-menu");
    await page.keyboard.press("Escape"); await page.waitForTimeout(500);
    if (await page.locator(".msc-action-menu").count()) await page.locator(".msc-action-menu-cancel").click();
    await page.waitForTimeout(400);
    await plus.click(); await page.waitForTimeout(800);
    r.measures.headerButtonsAfter = await hdr(); r.measures.homeTeacherTextAfter = (await page.locator(".msc-home-teacher").innerText()).slice(0, 300);
    r.measures.menuOpenedByPlus = await page.locator(".msc-action-menu").count(); check(r.measures.menuOpenedByPlus === 0, "plus in teacher pane opened a menu");
    const tops = await page.evaluate(() => { const rows = [...document.querySelectorAll(".msc-home-teacher *")].filter(e => e.children.length === 0 && /回答 2|今天/.test(e.textContent || "")); return rows.map(e => ({ t: (e.textContent || "").slice(0, 12), top: Math.round(e.getBoundingClientRect().top) })); });
    r.measures.segmentTops = tops;
    r.measures.oldSegmentAbove = tops.length >= 1; check(tops.some((x: { t: string }) => x.t.startsWith("回答 2")), "old segment text missing after new topic");
    await shot("after-new-topic");
    const composer = page.locator(".msc-home-teacher .msc-composer-input:visible, .msc-home-teacher .msc-home-composer-input:visible").first();
    r.measures.composerValue = await composer.inputValue().catch(() => null);
  });
}

/** Wide: 换个话题 in the "…" menu. */
async function wideMore(theme: string) {
  await fresh(1280, theme);
  await guarded("wide-teacher-more-menu", 1280, theme, async ({ r, check, shot }) => {
    await twoTurns();
    await page.locator(".msc-home-teacher .msc-session-header .msc-action-menu-trigger:visible, .msc-header-pane-slot-actions .msc-action-menu-trigger:visible").first().click(); await page.locator(".msc-action-menu").waitFor();
    const items = await menuItems(); r.measures.moreItems = items; check(items.some(i => i.includes("换个话题")), `... menu lacks 换个话题: ${JSON.stringify(items)}`);
    await shot("teacher-more-menu");
    await page.locator(".msc-action-menu [role=menuitem]", { hasText: "换个话题" }).click(); await page.waitForTimeout(800);
    r.measures.oldTextStillPresent = (await page.locator(".msc-home-teacher", { hasText: "回答 2" }).count()) > 0; check(r.measures.oldTextStillPresent === true, "old segment gone after 换个话题");
  });
}

/** Scenario 5: free account with one teammate. */
async function freeLimit(width: number, theme: string) {
  await fresh(width, theme, "&cloud=free");
  await guarded("free-limit-notice", width, theme, async ({ r, check, shot }) => {
    r.measures.planNote = "cloud=free in bootstrap";
    await page.locator(".msc-mates-new-mate").first().click(); await page.locator("#mate-new-name").fill("小雨"); await page.locator(".msc-mates-add-form button[type=submit]").click();
    await page.locator(".msc-mates-row strong, .msc-mates-pill strong", { hasText: "小雨" }).first().waitFor({ state: "attached" });
    await page.waitForTimeout(600);
    if (!wide(width)) { await page.goBack().catch(() => {}); await page.waitForTimeout(600); r.measures.viewAfterAddBack = await home().getAttribute("data-view"); }
    const plus = page.locator(".msc-mobile-new"); await plus.click(); await page.locator(".msc-action-menu").waitFor();
    await page.locator(".msc-action-menu [role=menuitem]", { hasText: "添加队友" }).click();
    await page.locator(".msc-mates-limit[role=dialog]").waitFor({ timeout: 5000 });
    const dialogText: string = (await page.locator(".msc-mates-limit p").innerText()).trim(); r.measures.dialogText = dialogText; check(dialogText.includes("Pro"), `limit text: ${dialogText}`);
    r.measures.buttons = await page.locator(".msc-mates-limit button").allInnerTexts();
    const addPane = await page.locator("#mate-new-name").isVisible().catch(() => false); r.measures.addPaneOpened = addPane; check(!addPane, "add pane opened despite limit");
    await shot("limit-notice");
    await page.keyboard.press("Escape"); await page.waitForTimeout(400);
    check(await page.locator(".msc-mates-limit").count() === 0, "limit dialog did not close on Escape");
    // group chat for free
    await page.locator(".msc-mobile-new").click(); await page.locator(".msc-action-menu").waitFor();
    await page.locator(".msc-action-menu [role=menuitem]", { hasText: "新建群聊" }).click(); await page.locator(".msc-mates-limit[role=dialog]").waitFor({ timeout: 5000 });
    r.measures.groupDialogText = (await page.locator(".msc-mates-limit p").innerText()).trim();
    await shot("group-limit-notice");
  });
}

try {
  for (const theme of ["day", "night"]) { await wideLayout(theme); await widePlus(theme); await wideMore(theme); await phone(theme); }
  await freeLimit(1280, "day"); await freeLimit(390, "day");
} finally {
  const failed = results.filter(r => r.status === "fail");
  await writeFile(`${output}/results.json`, JSON.stringify({ pageErrors, summary: { total: results.length, failed: failed.length }, results }, null, 2));
  console.log(`done: ${results.length} scenes, ${failed.length} failed, ${pageErrors.length} page errors`);
  await browser.close(); await fixture.server.close(); process.exit(failed.length || pageErrors.length ? 1 : 0);
}
