/** S7 主页老师对话气泡式连续对话（居中一列、左右气泡、时间行、胶囊输入条、无欢迎卡）的截图驱动。
 * 完整应用 + 本地合成后端（teammates-app-server.ts），不调真实模型、不访问外网。
 * 输出：STUDYWAM_TEACHER_BUBBLES_OUTPUT（默认在 scratchpad 下 teacher-bubbles-shots/），含 results.json。 */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";

const require = createRequire("/opt/node-tools/noop.js");
const { chromium } = process.env.STUDYWAM_PLAYWRIGHT_PATH ? await import(process.env.STUDYWAM_PLAYWRIGHT_PATH) : require("playwright");
const output = process.env.STUDYWAM_TEACHER_BUBBLES_OUTPUT || "/tmp/claude-0/-home-user-studywam/95c68662-32ae-5b3d-a98d-c6fab59a76b6/scratchpad/teacher-bubbles-shots";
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


const STUDENT = ".msc-line-answer, .msc-line-problem, .msc-line-chat-ask";
const TEACHER = ".msc-line-reply, .msc-line-question, .msc-line-feedback";
const GREETING = /(夜深了|早上好|上午好|中午好|下午好|晚上好)/;
const dayNight = ["day", "night"];
const teacherRow = () => page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: "老师" }) }).first();

/** 气泡、列、纸背景、输入条的几何与颜色。 */
async function measureBubbles() {
  return page.evaluate(({ student, teacher }: { student: string; teacher: string }) => {
    const vw = window.innerWidth, vh = window.innerHeight; const out: Record<string, any> = { viewportWidth: vw, viewportHeight: vh };
    const vis = (e: Element | null) => { if (!e) return false; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0"; };
    const root = document.querySelector(".msc-home-teacher") as HTMLElement | null;
    const lane = root?.querySelector(".teacher-bubble-lane") as HTMLElement | null;
    const column = root?.querySelector(".msc-conversation-column") as HTMLElement | null;
    out.hasLane = !!lane; out.hasBubbleColumn = !!root?.querySelector(".msc-conversation-column.is-teacher-bubbles");
    if (lane) { const r = lane.getBoundingClientRect(); out.laneLeft = +r.left.toFixed(1); out.laneRight = +r.right.toFixed(1); out.laneWidth = +r.width.toFixed(1); }
    if (column) { const r = column.getBoundingClientRect(); out.columnLeft = +r.left.toFixed(1); out.columnRight = +r.right.toFixed(1); out.columnWidth = +r.width.toFixed(1); }
    if (lane && column) out.laneCenterDeviation = +Math.abs((out.laneLeft + out.laneRight) / 2 - (out.columnLeft + out.columnRight) / 2).toFixed(1);
    const cv = document.createElement("canvas"); cv.width = cv.height = 1; const cx = cv.getContext("2d", { willReadFrequently: true })!;
    const rgba = (css: string): [number, number, number, number] => { cx.clearRect(0, 0, 1, 1); cx.fillStyle = "#000"; cx.fillStyle = css; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
    const lum = ([r, g, b]: number[]) => { const f = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const over = (top: [number, number, number, number], bottom: [number, number, number, number]): [number, number, number, number] => { const a = top[3]; return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1]; };
    const backdrop = (el: Element) => { let c: [number, number, number, number] = [255, 255, 255, 1]; const chain: Element[] = []; for (let n: Element | null = el; n; n = n.parentElement) chain.push(n); for (const n of chain.reverse()) { const bg = rgba(getComputedStyle(n).backgroundColor); if (bg[3] > 0) c = over(bg, c); } return c; };
    const contrast = (el: Element) => {
      let target: Element = el; const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let tn: Node | null;
      while ((tn = walker.nextNode())) { if ((tn.textContent || "").trim()) { target = tn.parentElement || el; break; } }
      const fg = rgba(getComputedStyle(target).color); const bg = backdrop(el); const fgc = over(fg, bg);
      const l1 = lum(fgc), l2 = lum(bg); const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      return { ratio: +ratio.toFixed(2), color: getComputedStyle(target).color, background: `rgb(${bg.slice(0, 3).map(Math.round).join(",")})`, text: (target.textContent || "").trim().slice(0, 24) };
    };
    const info = (list: Element[]) => list.filter(vis).map(e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { left: +r.left.toFixed(1), right: +r.right.toFixed(1), width: +r.width.toFixed(1), radius: cs.borderTopLeftRadius, shadow: cs.boxShadow, ...contrast(e) }; });
    const students = info([...(root?.querySelectorAll(student) ?? [])]); const teachers = info([...(root?.querySelectorAll(teacher) ?? [])]);
    out.studentCount = students.length; out.teacherCount = teachers.length; out.students = students; out.teachers = teachers;
    out.minContrast = +Math.min(...[...students, ...teachers].map(b => b.ratio), 99).toFixed(2);
    out.studentContrast = students[0]?.ratio; out.teacherContrast = teachers[0]?.ratio;
    out.studentContrastDetail = students[0]; out.teacherContrastDetail = teachers[0];
    if (lane) {
      const lw = out.laneWidth, ll = out.laneLeft, lr = out.laneRight;
      out.studentRightGap = students.length ? +Math.min(...students.map(b => lr - b.right)).toFixed(1) : null;
      out.teacherLeftGap = teachers.length ? +Math.min(...teachers.map(b => b.left - ll)).toFixed(1) : null;
      out.studentMaxRatio = students.length ? +Math.max(...students.map(b => b.width / lw)).toFixed(3) : null;
      out.teacherMaxRatio = teachers.length ? +Math.max(...teachers.map(b => b.width / lw)).toFixed(3) : null;
    }
    const scroll = root?.querySelector(".msc-conversation-scroll") as HTMLElement | null; const paper: string[] = [];
    for (let n: HTMLElement | null = scroll; n && n !== root?.parentElement; n = n.parentElement) { const bi = getComputedStyle(n).backgroundImage; if (bi !== "none") paper.push(`${n.tagName.toLowerCase()}.${String(n.className).trim().split(/\s+/).slice(0, 2).join(".")}: ${bi.slice(0, 60)}`); }
    for (const l of root?.querySelectorAll(".msc-working-line .msc-line-list") ?? []) { const bi = getComputedStyle(l).backgroundImage; if (bi !== "none") paper.push(`.msc-line-list: ${bi.slice(0, 60)}`); }
    out.paperLayers = paper;
    const comp = root?.querySelector(".msc-chat-composer") as HTMLElement | null;
    if (comp && vis(comp)) { const r = comp.getBoundingClientRect(); const cs = getComputedStyle(comp); out.composerVisible = true; out.composerBottomGap = +(vh - r.bottom).toFixed(1); out.composerLeft = +r.left.toFixed(1); out.composerRight = +(vw - r.right).toFixed(1); out.composerWidth = +r.width.toFixed(1); out.composerHeight = +r.height.toFixed(1); out.composerRadius = cs.borderTopLeftRadius; out.composerShadow = cs.boxShadow; }
    else out.composerVisible = false;
    out.plusVisible = vis(root?.querySelector(".msc-composer-tools-trigger") ?? null);
    out.timeRows = [...(root?.querySelectorAll(".teacher-time-row") ?? [])].filter(vis).map(e => { const r = e.getBoundingClientRect(); return { text: (e.textContent || "").trim(), centerDeviation: lane ? +Math.abs((r.left + r.right) / 2 - (out.laneLeft + out.laneRight) / 2).toFixed(1) : null, textAlign: getComputedStyle(e).textAlign }; });
    const text = root?.innerText ?? "";
    out.greetingText = (text.match(/(夜深了|早上好|上午好|中午好|下午好|晚上好)/) || [])[0] ?? null;
    out.hasDesk = /摊在桌上的/.test(text);
    out.homeSheetVisible = vis(root?.querySelector(".paper-home-sheet") ?? null) || vis(document.querySelector(".paper-home-sheet"));
    out.homeBoxVisible = vis(root?.querySelector(".msc-home-composer") ?? null);
    out.welcomeVisible = vis(root?.querySelector(".msc-welcome-copy, .msc-welcome-state") ?? null);
    out.dueRow = /该复习了/.test(text);
    return out;
  }, { student: STUDENT, teacher: TEACHER });
}

/** 深度思考 / 联网搜索 开关：可见、可点吗。 */
async function toggleState() {
  return page.evaluate(() => {
    const root = document.querySelector(".msc-home-teacher"); const found: any[] = [];
    const vis = (e: Element) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0"; };
    for (const e of root?.querySelectorAll("button, [role='switch'], [role='checkbox'], label, input") ?? []) {
      const label = `${(e as HTMLElement).innerText ?? ""} ${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("title") ?? ""}`;
      const m = label.match(/深度思考|联网搜索/); if (!m) continue; const r = e.getBoundingClientRect();
      found.push({ kind: m[0], tag: e.tagName.toLowerCase(), role: e.getAttribute("role"), visible: vis(e), w: Math.round(r.width), h: Math.round(r.height), pressed: e.getAttribute("aria-checked") ?? e.getAttribute("aria-pressed"), disabled: (e as HTMLButtonElement).disabled === true });
    }
    return found;
  });
}

try {
  // 1. 对话中：气泡左右、列宽、无横线纸、对比度
  for (const [width, theme] of [[390, "day"], [390, "night"], [1280, "day"], [1280, "night"]] as [number, string][]) {
    const context = await fresh(width, theme);
    await guarded("01-bubbles-active", width, theme, async s => {
      await openTeacher(width); await turns(3, `B1${width}${theme}`);
      const m = await measureBubbles() as any; s.r.measures = m; await s.shot("active");
      s.check(m.hasLane && m.hasBubbleColumn, "no .teacher-bubble-lane / .is-teacher-bubbles column");
      s.check(m.studentCount >= 3 && m.teacherCount >= 3, `bubbles: students ${m.studentCount} teachers ${m.teacherCount} (<3)`);
      s.check(m.studentRightGap !== null && m.studentRightGap <= 16 && m.studentRightGap >= -1, `student bubble right edge ${m.studentRightGap}px from lane right (want 0..16)`);
      s.check(m.teacherLeftGap !== null && m.teacherLeftGap <= 16 && m.teacherLeftGap >= -1, `teacher bubble left edge ${m.teacherLeftGap}px from lane left (want 0..16)`);
      s.check(m.studentMaxRatio !== null && m.studentMaxRatio <= 0.8 + 2 / m.laneWidth, `student bubble ${(m.studentMaxRatio * 100).toFixed(1)}% of lane (>80%+2px)`);
      s.check(m.teacherMaxRatio !== null && m.teacherMaxRatio <= 0.88 + 2 / m.laneWidth, `teacher bubble ${(m.teacherMaxRatio * 100).toFixed(1)}% of lane (>88%+2px)`);
      s.check((m.paperLayers || []).length === 0, `ruled-paper layers present: ${JSON.stringify(m.paperLayers)}`);
      s.check(m.minContrast >= 4.5, `bubble text contrast ${m.minContrast} (<4.5): student ${JSON.stringify(m.studentContrastDetail)} teacher ${JSON.stringify(m.teacherContrastDetail)}`);
      s.check([...m.students, ...m.teachers].every((b: any) => b.shadow === "none"), "bubble has box-shadow");
      s.check(m.composerVisible && m.composerBottomGap <= 40, `composer bottom gap ${m.composerBottomGap}`);
      s.check(parseFloat(m.composerRadius) >= 16, `composer radius ${m.composerRadius} (not pill-like)`);
      if (width >= 1024) {
        s.check(m.laneWidth <= 780, `lane width ${m.laneWidth} > 780`);
        s.check(m.laneCenterDeviation <= 8, `lane off centre by ${m.laneCenterDeviation}px`);
      } else {
        s.check(m.laneLeft >= 8 && m.laneLeft <= 20 && m.viewportWidth - m.laneRight >= 8 && m.viewportWidth - m.laneRight <= 20, `phone lane margins ${m.laneLeft} / ${m.viewportWidth - m.laneRight} (want 12-16)`);
      }
      s.r.notes.push(`对比度 学生 ${m.studentContrast} 老师 ${m.teacherContrast}（最小 ${m.minContrast}）`);
    });
    await context.close();
  }

  // 2. 换个话题后：无问候卡、旧段气泡 + 时间行、底部输入条、发新话
  for (const width of [390, 1280]) {
    const context = await fresh(width, "day");
    await guarded("02-after-new-topic", width, "day", async s => {
      await openTeacher(width);
      const A = "独特句子甲：蓝鲸七十七"; const B = "独特句子乙：红狐八十八";
      await say(`${A} 先讲第一段`, `B2 第一段回答：${A}。`);
      await page.locator(".msc-mobile-new:visible").first().click(); await page.waitForTimeout(1500);
      const m = await measureBubbles() as any; s.r.measures = m; await s.shot("after-new-topic");
      const text = await page.locator(".msc-home-teacher").innerText();
      s.check(!m.homeSheetVisible, ".paper-home-sheet visible"); s.check(!GREETING.test(text), `greeting text present: ${(text.match(GREETING) || [])[0]}`);
      s.check(!m.hasDesk, "「摊在桌上的」present"); s.check(!m.homeBoxVisible, ".msc-home-composer (big home box) visible"); s.check(!m.welcomeVisible, "welcome block visible");
      s.check(text.includes(A), "previous segment text not shown above");
      s.check(m.studentCount >= 1 && m.teacherCount >= 1, `old segment not bubbles (students ${m.studentCount}, teachers ${m.teacherCount})`);
      s.check((m.timeRows || []).length >= 1, "no centred time row"); s.check((m.timeRows || []).every((t: any) => t.textAlign === "center" && t.centerDeviation <= 6), `time rows not centred: ${JSON.stringify(m.timeRows)}`);
      s.check(m.composerVisible && m.composerBottomGap <= 40, `composer at bottom? visible=${m.composerVisible} gap=${m.composerBottomGap}`);
      s.check((m.paperLayers || []).length === 0, `ruled paper: ${JSON.stringify(m.paperLayers)}`);
      if (width < 1024) {
        const side = m.viewportWidth - m.laneRight;
        s.check(m.laneLeft >= 8 && m.laneLeft <= 20 && side >= 8 && side <= 20, `S7 phone margins in the empty-today history view: lane ${m.laneLeft}/${side}px, composer ${m.composerLeft}/${m.composerRight}px (want 12-16, same as the active view)`);
      }
      await say(`${B} 再讲第二段`, `B2 第二段回答：${B}。`);
      const after = await measureBubbles() as any;
      s.r.measures = { afterNewTopic: m, afterSecondSay: { studentCount: after.studentCount, teacherCount: after.teacherCount, timeRows: after.timeRows, greetingText: after.greetingText, hasDesk: after.hasDesk, homeSheetVisible: after.homeSheetVisible } };
      s.check(after.timeRows.length >= 2, `after new say expected >=2 time rows, got ${after.timeRows.length}`);
      s.check(!after.greetingText && !after.homeSheetVisible, "greeting reappeared after the new sentence");
      const body = await page.locator(".msc-home-teacher").innerText(); s.check(body.includes(A) && body.includes(B), "A or B missing from the single thread");
      await s.shot("after-new-say");
    });
    await context.close();
  }

  // 3. reload 后
  for (const width of [390, 1280]) {
    const context = await fresh(width, "day");
    await guarded("03-resume-after-reload", width, "day", async s => {
      await openTeacher(width);
      const C = "独特句子丙：绿松鼠九十九";
      await say(`${C} 请讲一下`, `B3 回答：${C}，先写出已知条件。`);
      await page.waitForTimeout(1500);
      await page.reload(); await page.locator(".msc-app").waitFor({ timeout: 90_000 }); await page.locator(".msc-mates-row").first().waitFor(); await page.waitForTimeout(2500);
      if (width < 1024) {
        const v = await view(); s.check(v === "list", `after reload view=${v}`); await s.shot("after-reload-list");
        const preview = await teacherRow().innerText(); s.check(/B3|独特句子丙|已知条件/.test(preview), `teacher row preview lacks C: ${preview.replace(/\s+/g, " ")}`);
        await teacherRow().click(); await page.waitForTimeout(1200);
      } else await page.waitForTimeout(1200);
      const m = await measureBubbles() as any; const text = await page.locator(".msc-home-teacher").innerText().catch(() => "");
      s.r.measures = { viewNow: await view(), ...m, hasC: text.includes(C) };
      s.check(text.includes(C), "teacher pane after reload lacks C");
      s.check(!m.homeSheetVisible && !m.hasDesk, `welcome after reload: sheet=${m.homeSheetVisible} desk=${m.hasDesk} greeting=${m.greetingText}`);
      s.check(m.studentCount >= 1 && m.teacherCount >= 1, "reloaded segment not drawn as bubbles");
      s.check(m.composerVisible, "no bottom composer after reload");
      await s.shot("after-reload-pane");
    });
    await context.close();
  }

  // 4. 输入条开关
  for (const width of [1280, 390]) {
    const context = await fresh(width, "day");
    await guarded("04-composer-toggles", width, "day", async s => {
      await openTeacher(width); await turns(1, `B4${width}`);
      const direct = await toggleState();
      if (width >= 1024) {
        s.r.measures = { toggles: direct };
        for (const kind of ["深度思考", "联网搜索"]) s.check(!!direct.find((x: any) => x.kind === kind && x.visible), `${kind} switch not visible beside composer`);
        for (const kind of ["深度思考", "联网搜索"]) {
          const loc = page.locator(`.msc-home-teacher :is(button, [role=switch], [role=checkbox], label):visible:has-text("${kind}")`).first();
          if (await loc.count()) {
            const before = await toggleState();
            await loc.click({ timeout: 5000 }).catch((e: Error) => s.check(false, `${kind} click failed: ${e.message.split("\n")[0]}`)); await page.waitForTimeout(300);
            const after = await toggleState();
            s.r.notes.push(`${kind} 点击前 ${JSON.stringify(before.filter((x: any) => x.kind === kind).map((x: any) => x.pressed))} 后 ${JSON.stringify(after.filter((x: any) => x.kind === kind).map((x: any) => x.pressed))}`);
          }
        }
        await s.shot("toggles-wide");
      } else {
        s.check(!direct.some((x: any) => x.visible), `phone: switches visible outside the + panel: ${JSON.stringify(direct.filter((x: any) => x.visible))}`);
        const plus = page.locator(".msc-home-teacher .msc-composer-tools-trigger:visible").first();
        s.check(await plus.count() > 0, "no + trigger on phone");
        if (await plus.count()) {
          await plus.click(); await page.waitForTimeout(700);
          const inPanel = await page.evaluate(() => { const sheet = document.querySelector(".msc-composer-tools-sheet"); const t = sheet?.textContent ?? ""; return { sheet: !!sheet, deep: /深度思考/.test(t), web: /联网搜索/.test(t) }; });
          s.r.measures = { directBefore: direct, panel: inPanel };
          s.check(inPanel.sheet && inPanel.deep && inPanel.web, `+ panel lacks switches: ${JSON.stringify(inPanel)}`);
          await s.shot("toggles-plus-panel");
        }
      }
    });
    await context.close();
  }

  // 5. 顶栏 S5 不变；☰ → 主页 / goBack（有旧段的气泡视图）
  {
    const context = await fresh(390, "day");
    await guarded("05-menu-home-and-goback", 390, "day", async s => {
      await openTeacher(390); await turns(1, "B5");
      const live = await measureTop(390) as any;
      s.check(live.centerDeviation !== undefined && live.centerDeviation <= 6, `active: 老师 centre off by ${live.centerDeviation}`);
      s.check(live.moreRight !== undefined && live.moreRight <= 24, `active: … right margin ${live.moreRight}`); s.check(!live.brandVisible, "active: brand visible in pane");
      await page.locator(".msc-mobile-new:visible").first().click(); await page.waitForTimeout(1200);
      const top = await measureTop(390) as any;
      s.check(top.centerDeviation !== undefined && top.centerDeviation <= 6, `empty-today history view: 老师 centre off by ${top.centerDeviation}`);
      s.check(!top.brandVisible, "empty-today history view: brand visible in pane");
      if (top.moreRight === undefined) s.r.notes.push("当前段为空的历史视图里顶栏没有「…」（没有可操作的会话）；对话中有，右边距 " + live.moreRight + "px");
      else s.check(top.moreRight <= 24, `empty-today: … right margin ${top.moreRight}`);
      await s.shot("topbar-bubbles");
      await page.locator(".msc-mobile-menu").click(); await page.waitForTimeout(700);
      await page.locator(".msc-nav-drawer .msc-sidebar-item", { hasText: "主页" }).first().click(); await page.waitForTimeout(700);
      const v1 = await view(); s.check(v1 === "list", `after menu->home view=${v1}`);
      await teacherRow().click(); await page.waitForTimeout(800); const v2 = await view(); s.check(v2 === "pane", `reopen view=${v2}`);
      await page.goBack(); await page.waitForTimeout(700); const v3 = await view(); s.check(v3 === "list", `after goBack view=${v3}`);
      s.r.measures = { activeCenterDeviation: live.centerDeviation, activeMoreRight: live.moreRight, emptyCenterDeviation: top.centerDeviation, emptyMoreRight: top.moreRight ?? null, brandVisible: top.brandVisible, afterMenuHome: v1, reopened: v2, afterGoBack: v3, url: page.url() }; await s.shot("after-goback");
    });
    await context.close();
  }

  // 6. 新用户：欢迎页仍在
  for (const width of [390, 1280]) {
    const context = await fresh(width, "day");
    await guarded("06-new-user-welcome", width, "day", async s => {
      await openTeacher(width);
      const m = await measureBubbles() as any; const text = await page.locator(".msc-home-teacher").innerText();
      s.r.measures = { greetingText: m.greetingText, homeSheetVisible: m.homeSheetVisible, homeBoxVisible: m.homeBoxVisible, hasDesk: m.hasDesk, hasBubbleColumn: m.hasBubbleColumn };
      s.check(!!m.greetingText || GREETING.test(text), "no greeting for a brand-new user"); s.check(m.homeSheetVisible || m.homeBoxVisible, "no home sheet / home box for new user");
      s.check(!m.hasBubbleColumn, "bubble column used for a brand-new user");
      await s.shot("welcome");
    });
    await context.close();
  }

  // 7. 云端只有摘要的旧段自动显示：合成后端没有这类数据
  results.push({ scene: "07-cloud-summary-segment-autoload", width: 0, theme: "-", status: "not-covered", measures: {}, failures: [], notes: ["合成后端的本机历史每段都带正文，做不出只有摘要（cloudBody）的旧段；本场景未覆盖。单元测试 teacher-thread 覆盖自动取回逻辑。"] });
} finally {
  await browser.close(); await fixture.close();
  await writeFile(`${output}/results.json`, JSON.stringify({ results, pageErrors }, null, 2));
  console.log(results.map(r => `${r.status} ${r.scene} ${r.width}/${r.theme} ${r.file ?? ""}`).join("\n"));
  if (pageErrors.length) console.log("pageErrors", pageErrors.slice(0, 5));
}
if (results.some(r => r.status === "fail")) process.exitCode = 1;
