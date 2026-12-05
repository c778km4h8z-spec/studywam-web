/** 老师对话空间（PR #335）顶栏并入、横线纸铺满、往上翻旧段、接着今天的对话、弹簧动效的截图驱动。
 * 完整应用 + 本地合成后端（teammates-app-server.ts），不调真实模型、不访问外网。
 * 输出：STUDYWAM_TEACHER_SPACE_OUTPUT（默认在 scratchpad 下 teacher-space-shots-335/），含 results.json。 */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";

const require = createRequire("/opt/node-tools/noop.js");
const { chromium } = process.env.STUDYWAM_PLAYWRIGHT_PATH ? await import(process.env.STUDYWAM_PLAYWRIGHT_PATH) : require("playwright");
const output = process.env.STUDYWAM_TEACHER_SPACE_OUTPUT || "/tmp/claude-0/-home-user-studywam/95c68662-32ae-5b3d-a98d-c6fab59a76b6/scratchpad/teacher-space-shots-335";
await mkdir(output, { recursive: true });
const fixture = await createTeammatesAppServer(); await fixture.server.listen();
const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true, args: ["--no-sandbox"] });
const backend = async (name: string, body?: unknown) => { const r = await fetch(`${TEAMMATES_ORIGIN}/__background/${name}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }); if (!r.ok) throw new Error(`${name} ${r.status}`); return r.json() as Promise<any>; };

type Result = { scene: string; file?: string; width: number; theme: string; status: "pass" | "fail" | "not-covered"; measures: Record<string, unknown>; failures: string[]; notes: string[] };
const results: Result[] = []; const pageErrors: string[] = [];
let page: any;
let counter = 0;

async function fresh(width: number, theme: string, reduced = true) {
  await backend("reset", {});
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : width === 744 ? 1133 : 800 }, deviceScaleFactor: width === 390 ? 2 : 1,
    reducedMotion: reduced ? "reduce" : "no-preference", serviceWorkers: "block" });
  // The shared fixture's /api/check-usage has no webSearchEnabled, so the web-search switch never shows; patch the response in this driver only.
  await context.addInitScript(() => {
    let wrapped: typeof fetch | undefined = window.fetch;
    Object.defineProperty(window, "fetch", { configurable: true, get: () => wrapped, set: (original: typeof fetch) => {
      wrapped = async (input, init) => {
        const response = await original(input, init);
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (/check-usage/.test(url)) { const body = await response.clone().json().catch(() => null); if (body) return Response.json({ ...body, webSearchEnabled: true }); }
        return response;
      };
    } });
  });
  page = await context.newPage(); page.setDefaultTimeout(30_000);
  page.on("pageerror", (error: Error) => pageErrors.push(`${width}/${theme}: ${error.message}`));
  await context.route("**/*", async (route: any) => { const url = route.request().url(); if (url.startsWith(TEAMMATES_ORIGIN) || /^(data|blob):/.test(url)) await route.continue(); else await route.abort(); });
  await page.goto(`${TEAMMATES_ORIGIN}/?theme=${theme}&locale=zh`); await page.locator(".msc-app").waitFor({ timeout: 90_000 });
  await page.locator(".msc-mates-row").first().waitFor();
  await page.waitForTimeout(600);
  return context;
}
const home = () => page.locator(".msc-home-page");
const view = async () => home().getAttribute("data-view");
const wide = (width: number) => width >= 1024;
async function openTeacher(width: number) {
  if (!wide(width) && await view() === "list") await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "老师" }) }).first().click();
  await page.waitForTimeout(400);
}
let replyNo = 0;
/** One turn: the first uses the home composer, later ones the in-session composer. */
async function say(text: string, reply: string) {
  await backend("scenario", { text: reply });
  const input = page.locator(".msc-home-teacher .msc-composer-input:visible, .msc-home-teacher .msc-home-composer-input:visible").first();
  await input.fill(text);
  const send = page.locator(".msc-home-teacher .msc-chat-send:visible, .msc-home-teacher .msc-home-send:visible").first();
  await send.click();
  await page.locator(".msc-home-teacher", { hasText: reply }).first().waitFor({ timeout: 40_000 });
  await page.waitForFunction(() => !document.querySelector(".msc-home-teacher .msc-chat-send[aria-label*='停止'], .msc-home-teacher [aria-busy='true']"), null, { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(500);
  replyNo++;
}
async function turns(n: number, tag: string) {
  for (let i = 1; i <= n; i++) await say(`${tag} 问题 ${i}：请讲一下第 ${i} 步`, `${tag} 回答 ${i}：第 ${i} 步先写出已知条件，再检查等式。`);
}

function scene(name: string, width: number, theme: string) {
  const r: Result = { scene: name, width, theme, status: "pass", measures: {}, failures: [], notes: [] };
  results.push(r);
  const check = (ok: boolean, message: string) => { if (!ok) { r.failures.push(message); r.status = "fail"; } };
  const shot = async (label: string) => {
    await page.waitForTimeout(400);
    const file = `${output}/${String(++counter).padStart(2, "0")}-${label}-${width}-${theme}.png`;
    await page.screenshot({ path: file }); r.file = r.file ? `${r.file}, ${file}` : file;
  };
  return { r, check, shot };
}
async function guarded(name: string, width: number, theme: string, body: (s: ReturnType<typeof scene>) => Promise<void>) {
  const s = scene(name, width, theme);
  try { await body(s); } catch (error) { s.r.status = "fail"; s.r.failures.push(`exception: ${String((error as Error).message).split("\n")[0]}`); try { await page.screenshot({ path: `${output}/debug-${name.replace(/\W+/g, "_")}-${width}-${theme}.png` }); } catch { /* ignore */ } }
  console.log(`${s.r.status.toUpperCase()} ${name} ${width}/${theme} ${s.r.failures.join(" | ")}`);
}

async function measureTop(width: number) {
  return page.evaluate((w: number) => {
    const vw = window.innerWidth, vh = window.innerHeight; const out: Record<string, any> = { viewportWidth: vw, viewportHeight: vh };
    const vis = (e: Element | null) => { if (!e) return false; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0"; };
    const slot = document.querySelector(".msc-header-pane-slot") as HTMLElement | null;
    const content = document.querySelector(".msc-header-pane-slot-content") as HTMLElement | null;
    out.slotVisible = vis(slot) && vis(content);
    const byline = content?.querySelector(".msc-teacher-byline") as HTMLElement | null;
    if (byline && vis(byline)) {
      const range = document.createRange(); range.selectNodeContents(byline); const rr = range.getBoundingClientRect(); const br = byline.getBoundingClientRect();
      out.bylineText = byline.innerText.trim(); out.bylineCenter = +(br.left + br.width / 2).toFixed(1); out.bylineTextCenter = +(rr.left + rr.width / 2).toFixed(1);
      out.centerDeviation = +Math.abs(out.bylineTextCenter - vw / 2).toFixed(1); out.centerDeviationElement = +Math.abs(out.bylineCenter - vw / 2).toFixed(1);
    }
    const act = content?.querySelector(".msc-header-pane-slot-actions") as HTMLElement | null;
    if (act && vis(act)) { const r = act.getBoundingClientRect(); out.moreRight = +(vw - r.right).toFixed(1); out.moreLeft = +r.left.toFixed(1); }
    const brand = document.querySelector(".msc-mobile-brand") as HTMLElement | null;
    out.brandVisible = vis(brand); if (brand) { const r = brand.getBoundingClientRect(); out.brandBox = `${Math.round(r.width)}x${Math.round(r.height)}`; }
    const sh = document.querySelector(".msc-home-teacher .msc-session-header") as HTMLElement | null;
    out.sessionHeaderVisible = vis(sh); out.sessionHeaderExists = !!sh;
    out.paneBackCount = document.querySelectorAll(".msc-home-pane-back").length;
    const title = document.querySelector(".msc-title-row") as HTMLElement | null; if (title) { const r = title.getBoundingClientRect(); out.titleRowBottom = Math.round(r.bottom); out.titleRowHeight = Math.round(r.height); }
    const menu = document.querySelector(".msc-mobile-menu") as HTMLElement | null; const plus = document.querySelector(".msc-mobile-new") as HTMLElement | null;
    out.menuVisible = vis(menu); out.plusVisible = vis(plus); out.plusLabel = plus?.getAttribute("aria-label");
    const scroll = document.querySelector(".msc-home-teacher .msc-conversation-scroll") as HTMLElement | null;
    if (scroll) {
      const sr = scroll.getBoundingClientRect(); out.scrollTop = Math.round(sr.top); out.scrollHeight = Math.round(sr.height); out.scrollRatio = +(sr.height / vh).toFixed(3);
      const bandTop = out.titleRowBottom ?? 0; const extra: string[] = [];
      for (const el of document.querySelectorAll(".msc-home-teacher *")) {
        if (el.contains(scroll) || scroll.contains(el)) continue; const r = el.getBoundingClientRect(); if (!vis(el)) continue;
        if (r.bottom <= sr.top + 0.5 && r.top >= bandTop - 0.5 && r.height >= 8 && r.width >= vw * 0.5) extra.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).trim().split(/\s+/).join(".")}(${Math.round(r.height)}h)`);
      }
      out.rowsAboveScroll = extra; out.gapTitleToScroll = Math.round(sr.top - bandTop);
      const probe = document.createElement("i"); probe.style.cssText = "position:fixed;background:var(--notebook);width:1px;height:1px"; document.body.appendChild(probe); const nb = getComputedStyle(probe).backgroundColor; probe.remove();
      out.notebookColor = nb; let paper: HTMLElement | null = null; let paperName = ""; const chain: any[] = [];
      for (let n: HTMLElement | null = scroll; n && n !== document.body; n = n.parentElement) {
        const cs = getComputedStyle(n); const r = n.getBoundingClientRect(); const name = `${n.tagName.toLowerCase()}.${String(n.className).trim().split(/\s+/).slice(0, 3).join(".")}`;
        chain.push({ el: name, bg: cs.backgroundColor, img: cs.backgroundImage !== "none", l: +r.left.toFixed(1), r: +r.right.toFixed(1) });
        if (!paper && (cs.backgroundColor === nb || cs.backgroundImage.includes("gradient"))) { paper = n; paperName = name; }
      }
      out.paperChain = chain.slice(0, 6);
      // What is actually painted/hit: probe along the middle of the scroll area from both edges (an ancestor with overflow:hidden clips the box).
      const midY = sr.top + Math.min(sr.height / 2, 200); let pl = vw, pr = 0;
      for (let x = 0; x < Math.min(60, vw / 2); x++) { const e = document.elementFromPoint(x, midY); if (e && scroll.contains(e)) { pl = x; break; } }
      for (let x = vw - 1; x > Math.max(vw - 60, vw / 2); x--) { const e = document.elementFromPoint(x, midY); if (e && scroll.contains(e)) { pr = x + 1; break; } }
      out.paintedLeft = pl; out.paintedRight = pr;
      const col = scroll.closest(".msc-conversation-column") as HTMLElement | null; if (col) { const cs = getComputedStyle(col); out.columnOverflow = `${cs.overflowX}/${cs.overflowY}`; const cr = col.getBoundingClientRect(); out.columnBox = `${+cr.left.toFixed(1)}..${+cr.right.toFixed(1)}`; }
      if (paper) { const r = paper.getBoundingClientRect(); out.paperEl = paperName; out.paperLeft = +r.left.toFixed(1); out.paperRight = +r.right.toFixed(1); }
      const first = document.querySelector(".msc-home-teacher [class*='msc-line-'], .msc-home-teacher .msc-student-enter") as HTMLElement | null;
      if (first) { const range = document.createRange(); range.selectNodeContents(first); const rects = [...range.getClientRects()].filter(r => r.width > 0); const left = rects.length ? Math.min(...rects.map(r => r.left)) : first.getBoundingClientRect().left; out.firstMessageTextLeft = +left.toFixed(1); out.firstMessageClass = String(first.className).trim().split(/\s+/).slice(0, 3).join("."); }
    }
    const composer = document.querySelector(".msc-home-teacher .msc-chat-composer, .msc-home-teacher .msc-home-composer") as HTMLElement | null;
    if (composer) { const r = composer.getBoundingClientRect(); out.composerLeft = +r.left.toFixed(1); out.composerRight = +(vw - r.right).toFixed(1); out.composerRadius = getComputedStyle(composer).borderRadius; }
    return out;
  }, width);
}

const dayNight = ["day", "night"];
const teacherRow = () => page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "老师" }) }).first();
try {
  // 1. 对话中顶栏
  for (const [width, theme] of [[390, "day"], [390, "night"], [744, "day"], [1280, "day"], [1280, "night"]] as [number, string][]) {
    const context = await fresh(width, theme);
    await guarded("01-active-topbar", width, theme, async s => {
      await openTeacher(width); await turns(width === 390 ? 7 : width === 744 ? 13 : 3, `S1${width}${theme}`);
      const m = await measureTop(width) as any; s.r.measures = m; await s.shot("active");
      const msgs = await page.locator(".msc-home-teacher").innerText();
      s.check((msgs.match(/回答 \d/g) || []).length >= 3, "fewer than 3 teacher answers rendered");
      s.check(m.paneBackCount === 0, `.msc-home-pane-back present (${m.paneBackCount})`);
      if (width < 1024) {
        s.check(m.slotVisible, "slot content not visible");
        s.check(m.centerDeviation !== undefined && m.centerDeviation <= 6, `老师 centre off by ${m.centerDeviation}px (text), ${m.centerDeviationElement}px (element)`);
        s.check(m.moreRight !== undefined && m.moreRight <= 24, `… right margin ${m.moreRight}px`);
        s.check(!m.brandVisible, `.msc-mobile-brand visible (${m.brandBox})`);
        s.check(!m.sessionHeaderVisible, ".msc-session-header visible");
        s.check((m.rowsAboveScroll || []).length === 0, `rows above conversation besides app bar: ${JSON.stringify(m.rowsAboveScroll)}`);
        s.check(m.scrollRatio >= 0.55, `conversation area ${m.scrollHeight}px = ${m.scrollRatio} (<0.55)`);
        s.check(m.paperLeft !== undefined && Math.abs(m.paperLeft) <= 1 && Math.abs(m.paperRight - m.viewportWidth) <= 1, `paper box edges ${m.paperLeft}..${m.paperRight} vs viewport ${m.viewportWidth} (${m.paperEl})`);
        s.check(Math.abs(m.paintedLeft) <= 1 && Math.abs(m.paintedRight - m.viewportWidth) <= 1, `paper actually painted/hit-testable only ${m.paintedLeft}..${m.paintedRight} of ${m.viewportWidth} (column ${m.columnBox}, overflow ${m.columnOverflow})`);
        const [tl, th, pad] = width === 390 ? [14, 24, 18] : [30, 40, 36];
        s.check(m.firstMessageTextLeft >= tl && m.firstMessageTextLeft <= th, `first message text left ${m.firstMessageTextLeft} not in ${tl}..${th}`);
        s.check(Math.abs(m.composerLeft - pad) <= 1 && Math.abs(m.composerRight - pad) <= 1, `composer card margins: left ${m.composerLeft} right ${m.composerRight}, expected ${pad}`);
        s.check(m.paintedLeft <= 1 && m.paintedRight >= m.viewportWidth - 1, `S6 paper painted ${m.paintedLeft}..${m.paintedRight} of ${m.viewportWidth}`);
        // 「回到最新」：往上滚后出现，整个按钮必须在屏幕内。
        await page.evaluate(() => { const sc = document.querySelector(".msc-home-teacher .msc-conversation-scroll") as HTMLElement | null; if (sc) sc.scrollTop = 0; });
        await page.waitForTimeout(700);
        const jump = await page.evaluate(() => { const b = document.querySelector(".msc-home-teacher .msc-jump-to-latest") as HTMLElement | null; if (!b) return null; const r = b.getBoundingClientRect(); return { left: +r.left.toFixed(1), right: +r.right.toFixed(1), rightGap: +(window.innerWidth - r.right).toFixed(1), width: +r.width.toFixed(1) }; });
        s.r.measures = { ...(s.r.measures as object), jump };
        s.check(!!jump && jump.rightGap >= 4 && jump.left >= 0 && jump.width >= 30, `jump-to-latest not fully visible: ${JSON.stringify(jump)}`);
      } else {
        s.check(!m.slotVisible, "slot visible at 1280");
        s.check(m.sessionHeaderVisible, ".msc-session-header (title row in pane) not visible at 1280");
      }
    });
    await context.close();
  }

  // 2. 列表页顶栏
  { const context = await fresh(390, "day");
    await guarded("02-list-topbar", 390, "day", async s => {
      s.check(await view() === "list", `view=${await view()}`);
      const m = await measureTop(390) as any; s.r.measures = { slotVisible: m.slotVisible, brandVisible: m.brandVisible, brandBox: m.brandBox }; await s.shot("list");
      s.check(!m.slotVisible, "slot visible on list"); s.check(m.brandVisible, "brand not visible on list");
    }); await context.close(); }

  // 3. ☰ → 主页 / goBack
  { const context = await fresh(390, "day");
    await guarded("03-menu-home-and-goback", 390, "day", async s => {
      await openTeacher(390); await turns(1, "S3"); s.check(await view() === "pane", "pane not opened");
      await page.locator(".msc-mobile-menu").click(); await page.waitForTimeout(700); await s.shot("drawer");
      await page.locator(".msc-nav-drawer .msc-sidebar-item", { hasText: "主页" }).first().click(); await page.waitForTimeout(700);
      const v1 = await view(); s.check(v1 === "list", `after menu->home view=${v1}`);
      await teacherRow().click(); await page.waitForTimeout(600); const v2 = await view(); s.check(v2 === "pane", `reopen view=${v2}`);
      await page.goBack(); await page.waitForTimeout(700); const v3 = await view(); s.check(v3 === "list", `after goBack view=${v3}`);
      s.r.measures = { afterMenuHome: v1, reopened: v2, afterGoBack: v3, url: page.url() }; await s.shot("after-goback");
    }); await context.close(); }

  // 4. 顶栏「…」
  { const context = await fresh(390, "day");
    await guarded("04-topbar-more-menu", 390, "day", async s => {
      await openTeacher(390); await turns(2, "S4");
      const more = page.locator(".msc-header-pane-slot-content .msc-action-menu-trigger:visible").first();
      s.check(await more.count() > 0, "no … trigger in the top bar slot");
      await more.click(); await page.waitForTimeout(600); await s.shot("more-menu");
      const entry = page.locator('[data-session-menu-action="side-chat"]').first();
      const items = await page.locator('[role="menuitem"]').allInnerTexts();
      s.r.measures = { items: items.map((t: string) => t.trim()) };
      s.check(await page.locator('[role="menuitem"][data-session-menu-action="side-chat"]').count() > 0, "旁支追问 not found by [role=menuitem]");
      s.check(await entry.count() > 0 && /旁支追问/.test(await entry.innerText().catch(() => "")), "menu lacks 旁支追问");
      if (await entry.count()) await entry.click();
      await page.waitForTimeout(900); await s.shot("side-chat-sheet");
      const info = await page.evaluate(() => { const el = document.querySelector(".msc-side-chat-entry.is-open") as HTMLElement | null; if (!el) return null; const r = el.getBoundingClientRect(); return { position: getComputedStyle(el).position, bottomGap: Math.round(window.innerHeight - r.bottom), height: Math.round(r.height) }; });
      s.r.measures = { ...(s.r.measures as object), sheet: info }; s.check(!!info, "bottom sheet (.msc-side-chat-entry.is-open) not opened");
    }); await context.close(); }

  // 5. 往上翻看以前的段
  for (const width of [390, 1280]) {
    const context = await fresh(width, "day");
    await guarded("05-older-segments", width, "day", async s => {
      await openTeacher(width);
      const A = "独特句子甲：蓝鲸七十七"; const B = "独特句子乙：红狐八十八";
      await say(`${A} 先讲第一段`, `S5 第一段回答：${A}。`);
      const btn = page.locator(".msc-mobile-new:visible").first();
      const label = await btn.getAttribute("aria-label"), title = await btn.getAttribute("title");
      s.check(label === "换个话题" && title === "换个话题", `button aria-label=${label} title=${title}`);
      await btn.click(); await page.waitForTimeout(1200);
      const shown = await page.locator(".teacher-thread-segment", { hasText: A }).count();
      const divider = await page.locator(".teacher-thread-divider").count();
      const dividerText = await page.locator(".teacher-thread-divider").first().getAttribute("aria-label").catch(() => null);
      s.r.measures = { buttonLabel: label, buttonTitle: title, segmentWithA: shown, dividers: divider, dividerText };
      s.check(shown > 0, "A not in an older segment right after 换个话题");
      s.check(divider > 0, "no date divider");
      await say(`${B} 再讲第二段`, `S5 第二段回答：${B}。`);
      await page.evaluate(() => { const sc = document.querySelector(".msc-home-teacher .msc-conversation-scroll") as HTMLElement | null; if (sc) sc.scrollTop = 0; });
      await page.waitForTimeout(900);
      await page.evaluate(() => document.querySelector(".teacher-thread-divider")?.scrollIntoView({ block: "center" })); await page.waitForTimeout(600);
      await s.shot("scrolled-up");
      const interactive = await page.evaluate(() => [...document.querySelectorAll(".teacher-thread-messages button:not([disabled])")].map(b => (b as HTMLElement).innerText.trim() || b.getAttribute("aria-label") || String((b as HTMLElement).className)).slice(0, 10));
      const optionsOrRetry = await page.locator(".teacher-thread-messages").locator("[class*='option'], [class*='retry'], .msc-review-chat-bar").count();
      const aInHistory = await page.locator(".teacher-thread", { hasText: A }).count();
      s.r.measures = { ...(s.r.measures as object), interactiveButtonsInOldSegments: interactive, optionOrRetryCount: optionsOrRetry, aInHistory, dividersAfter: await page.locator(".teacher-thread-divider").count() };
      s.check(aInHistory > 0, "A not in history after second segment");
      s.check(optionsOrRetry === 0, `interactive option/retry elements in old segments: ${optionsOrRetry}`);
      if (interactive.length) s.r.notes.push(`旧段内可点按钮（需人工判断）：${JSON.stringify(interactive)}`);
    });
    await context.close();
  }

  // 6. 打开 App 接着今天的对话
  for (const width of [390, 1280]) {
    const context = await fresh(width, "day");
    await guarded("06-resume-today", width, "day", async s => {
      await openTeacher(width);
      const C = "独特句子丙：绿松鼠九十九";
      await say(`${C} 请讲一下`, `S6 回答：${C}，先写出已知条件。`);
      await page.waitForTimeout(1500);
      await page.reload(); await page.locator(".msc-app").waitFor({ timeout: 90_000 }); await page.locator(".msc-mates-row").first().waitFor(); await page.waitForTimeout(2500);
      const v = await view();
      if (width < 1024) {
        const preview = await teacherRow().innerText();
        s.r.measures = { viewAfterReload: v, teacherRowText: preview.replace(/\s+/g, " ") };
        s.check(v === "list", `after reload view=${v}`); await s.shot("after-reload-list");
        s.check(/S6|独特句子丙|已知条件/.test(preview), `teacher row preview lacks C answer text: ${preview.replace(/\s+/g, " ")}`);
        await teacherRow().click(); await page.waitForTimeout(900);
      }
      const text = await page.locator(".msc-home-teacher").innerText().catch(() => "");
      s.r.measures = { ...(s.r.measures as object), viewNow: await view(), hasC: text.includes(C) };
      s.check(text.includes(C), "teacher pane after reload lacks C");
      await s.shot("after-reload-pane");
    });
    await context.close();
  }

  // 9. 动效
  {
    const context = await fresh(390, "day", false);
    await guarded("09-motion-spring", 390, "day", async s => {
      const anim = (sel: string) => page.evaluate((selector: string) => { const el = document.querySelector(selector); if (!el) return null; const cs = getComputedStyle(el); return { animationName: cs.animationName, animationDuration: cs.animationDuration, animationTimingFunction: cs.animationTimingFunction }; }, sel);
      // list -> pane: catch the pane right after the tap.
      await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "老师" }) }).first().click();
      const pane = await anim(".msc-mates-pane");
      await page.waitForTimeout(600);
      await backend("scenario", { text: "S9 回答：动效检查。" });
      await page.locator(".msc-home-teacher .msc-home-composer-input:visible, .msc-home-teacher .msc-composer-input:visible").first().fill("S9 提问");
      await page.locator(".msc-home-teacher .msc-home-send:visible, .msc-home-teacher .msc-chat-send:visible").first().click();
      const student = await page.waitForFunction(() => { const el = document.querySelector(".msc-student-enter"); if (!el) return null; const cs = getComputedStyle(el); return { animationName: cs.animationName, animationDuration: cs.animationDuration, animationTimingFunction: cs.animationTimingFunction }; }, null, { timeout: 15_000 }).then((h: any) => h.jsonValue());
      await page.locator(".msc-home-teacher", { hasText: "S9 回答" }).first().waitFor();
      await page.goBack();
      const paneAgain = await anim(".msc-mates-page[data-view='pane'] .msc-mates-pane");
      await page.waitForTimeout(600);
      await page.locator(".msc-mobile-menu").click();
      const drawer = await page.waitForFunction(() => { const el = document.querySelector(".msc-nav-drawer"); if (!el) return null; const cs = getComputedStyle(el); return { animationName: cs.animationName, animationDuration: cs.animationDuration, animationTimingFunction: cs.animationTimingFunction }; }, null, { timeout: 5_000 }).then((h: any) => h.jsonValue());
      s.r.measures = { student, drawer, paneOnOpen: pane, paneAfterListToPane: paneAgain };
      s.check(student?.animationDuration === "0.532s", `student duration ${student?.animationDuration}`);
      s.check(/linear\(/.test(student?.animationTimingFunction || ""), `student timing ${student?.animationTimingFunction}`);
      s.check(drawer?.animationDuration === "0.361s", `drawer duration ${drawer?.animationDuration}`);
      s.check(pane?.animationName === "msc-mates-slide-from-right", `pane animationName ${pane?.animationName}`);
    });
    await context.close();
    const reduced = await fresh(390, "day", true);
    await guarded("09b-motion-reduced", 390, "day", async s => {
      const anim = (sel: string) => page.evaluate((selector: string) => { const el = document.querySelector(selector); if (!el) return null; const cs = getComputedStyle(el); return { animationName: cs.animationName, animationDuration: cs.animationDuration }; }, sel);
      const off = (a: any) => !a || a.animationName === "none" || parseFloat(a.animationDuration) * (a.animationDuration.endsWith("ms") ? 1 : 1000) <= 1;
      await page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "老师" }) }).first().click();
      const pane = await anim(".msc-mates-pane"); await page.waitForTimeout(500);
      await backend("scenario", { text: "S9b 回答：动效检查。" });
      await page.locator(".msc-home-teacher .msc-home-composer-input:visible, .msc-home-teacher .msc-composer-input:visible").first().fill("S9b 提问");
      await page.locator(".msc-home-teacher .msc-home-send:visible, .msc-home-teacher .msc-chat-send:visible").first().click();
      await page.locator(".msc-home-teacher", { hasText: "S9b 回答" }).first().waitFor();
      const student = await anim(".msc-student-enter");
      await page.locator(".msc-mobile-menu").click(); await page.waitForTimeout(100);
      const drawer = await anim(".msc-nav-drawer");
      s.r.measures = { pane, student, drawer };
      s.check(off(pane), `pane animates under reduce: ${JSON.stringify(pane)}`); s.check(off(student), `student animates under reduce: ${JSON.stringify(student)}`); s.check(off(drawer), `drawer animates under reduce: ${JSON.stringify(drawer)}`);
    });
    await reduced.close();
  }
} finally {
  await browser.close(); await fixture.close();
  await writeFile(`${output}/results.json`, JSON.stringify({ results, pageErrors }, null, 2));
  console.log(results.map(r => `${r.status} ${r.scene} ${r.width}/${r.theme} ${r.file ?? ""}`).join("\n"));
  if (pageErrors.length) console.log("pageErrors", pageErrors.slice(0, 5));
}
if (results.some(r => r.status === "fail")) process.exitCode = 1;
