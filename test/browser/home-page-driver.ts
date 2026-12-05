/** Home page screenshots and behavior checks against the complete application and a local synthetic Queue.
 * Output: STUDYWAM_HOME_OUTPUT (default under /tmp). */
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";

const require = createRequire("/opt/node-tools/noop.js");
const { chromium } = process.env.STUDYWAM_PLAYWRIGHT_PATH ? await import(process.env.STUDYWAM_PLAYWRIGHT_PATH) : require("playwright");
const output = process.env.STUDYWAM_HOME_OUTPUT || "/tmp/studywam-home-shots";
await mkdir(output, { recursive: true });
const fixture = await createTeammatesAppServer(); await fixture.server.listen();
const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true, args: ["--no-sandbox"] });
const backend = async (name: string, body?: unknown) => { const r = await fetch(`${TEAMMATES_ORIGIN}/__background/${name}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }); if (!r.ok) throw new Error(`${name} ${r.status}`); return r.json() as Promise<any>; };

const JOB = "7d2f6b0e-5d3c-4c7e-9a41-2b8e1d0a9c11";
const issue = (number: number, errorType: string, confidence: string, transcript: string, hasFigure = false) => ({ imageIndex: 1, number, status: "problem", confidence, errorType, transcript, hasFigure });
const RESULT = { rawText: "", issues: [
  issue(2, "calculation", "certain", "2. 解方程 2x + 3 = 7，我写的是 x = 3"),
  issue(5, "concept", "image_affected", "5. 如图，三角形 ABC 中求角 B 的度数", true),
  issue(8, "unit_format", "certain", "8. 一根绳子长 2.5 米，剪去 80 厘米，还剩 1.7"),
], unreadable: [], allClear: false, hasRemainder: false, parseFailureCode: null, parseFailed: false, complete: true, imageCount: 1 };
const DONE = { status: "done", jobId: JOB, result: RESULT, seen: ["batch:1:2"] };
const PENDING = { status: "pending", jobId: JOB };

type ScrollMetrics = { scrollTop: number; scrollHeight: number; clientHeight: number; bottomDistance: number };
type Shot = { file: string; scene: string; width: number; theme: string; keyText: string[]; layout: unknown; scroll?: { before: ScrollMetrics; after?: ScrollMetrics } };
const shots: Shot[] = []; const notes: string[] = []; const failures: string[] = [];
let page: any;

async function fresh(width: number, theme: string) {
  await backend("reset", {});
  const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 800 }, reducedMotion: "reduce", serviceWorkers: "block" });
  page = await context.newPage(); page.setDefaultTimeout(45_000);
  page.on("pageerror", (error: Error) => notes.push(`pageerror ${width}/${theme}: ${error.message}`));
  await context.route("**/*", async (route: any) => { const url = route.request().url(); if (url.startsWith(TEAMMATES_ORIGIN) || /^(data|blob):/.test(url)) await route.continue(); else await route.abort(); });
  const query = `theme=${theme}&locale=zh`;
  // rosterSeed.ts expects a single back button; on the home page the teacher pane has its own, so the two teammates are added here.
  await page.goto(`${TEAMMATES_ORIGIN}/?${query}`); await page.locator(".msc-mates-page").waitFor({ timeout: 90_000 });
  for (const name of ["小雨", "Kai"]) {
    await toList(); await page.locator(".msc-mates-new-mate").click();
    await page.locator("#mate-new-name").fill(name); await page.locator(".msc-mates-add-form button[type=submit]").click();
    await page.locator(".msc-mates-pill strong", { hasText: name }).waitFor();
  }
  await toList();
  await page.locator(".msc-mates-new-group").click(); await page.locator("#mate-group-name").fill("数学小组");
  for (const member of ["小雨", "Kai"]) await page.locator(".msc-mates-group-members .msc-mates-check", { hasText: member }).locator("input").check();
  await page.locator(".msc-mates-group-form button[type=submit]").click(); await page.locator(".msc-mates-pill strong", { hasText: "数学小组" }).waitFor();
  await page.goto(`${TEAMMATES_ORIGIN}/?${query}`); await page.locator(".msc-app").waitFor({ timeout: 60_000 });
  await page.locator(".msc-mates-row").first().waitFor();
  await page.waitForTimeout(600);
  return context;
}
const row = (title: string) => page.locator(".msc-mates-row", { has: page.locator("strong", { hasText: title }) }).first();
async function toList() { const back = page.locator(".msc-mates-back.is-icon:visible"); if (await back.count()) await back.first().click(); else if (await page.locator(".msc-mobile-menu:visible").count()) { await page.locator(".msc-mobile-menu").click(); await page.locator(".msc-nav-drawer .msc-sidebar-item", { hasText: "主页" }).first().click(); } await page.waitForTimeout(300); }
async function shot(name: string, width: number, theme: string, scene: string, keyText: string[], scroll?: { before: ScrollMetrics; after?: ScrollMetrics }) {
  await page.waitForTimeout(500);
  const file = `${output}/${name}-${width}-${theme === "day" ? "day" : "night"}.png`;
  await page.screenshot({ path: file });
  const metrics = await page.evaluate(() => {
    const root = document.documentElement; const wide: string[] = [];
    for (const el of document.querySelectorAll("*")) { const r = (el as HTMLElement).getBoundingClientRect(); if (r.width > 0 && r.right > root.clientWidth + 1 && getComputedStyle(el).position !== "fixed") { wide.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(" ")[0]}(${Math.round(r.right)})`); if (wide.length >= 4) break; } }
    const check = document.querySelector("[data-homework-check]") as HTMLElement | null;
    const bubble = check?.closest(".msc-message, .msc-bubble, [class*=message]") as HTMLElement | null;
    return { scrollW: root.scrollWidth, clientW: root.clientWidth, bodyScrollW: document.body.scrollWidth, wide,
      check: check ? Math.round(check.getBoundingClientRect().width) : null, bubble: bubble ? [bubble.className, Math.round(bubble.getBoundingClientRect().width)] : null };
  });
  shots.push({ file, scene, width, theme, keyText, layout: metrics, ...(scroll ? { scroll } : {}) });
  notes.push(`${file.split("/").pop()} ${JSON.stringify(metrics)}`);
}
async function teacherScroll(): Promise<ScrollMetrics> {
  return page.locator(".msc-home-teacher .msc-conversation-scroll").evaluate((el: HTMLElement) => ({
    scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
    bottomDistance: el.scrollHeight - el.clientHeight - el.scrollTop,
  }));
}
async function visibleTeacherText(): Promise<string[]> {
  return page.locator(".msc-home-teacher .msc-conversation-scroll").evaluate((scroll: HTMLElement) => {
    const viewport = scroll.getBoundingClientRect();
    const walker = document.createTreeWalker(scroll, NodeFilter.SHOW_TEXT);
    const visible: string[] = [];
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const content = node.textContent || "";
      for (const match of content.matchAll(/第\s*\d+\s*步/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const rect = range.getBoundingClientRect();
        if (rect.bottom > viewport.top && rect.top < viewport.bottom) visible.push(match[0].replace(/\s+/g, " "));
      }
    }
    return visible.slice(0, 8);
  });
}
async function askTeacher(text: string, reply: string, check: unknown, wait: string) {
  await backend("scenario", { text: reply, homeworkCheck: check });
  await page.locator(".msc-home-composer-input").fill(text);
  await page.locator(".msc-home-send").click();
  try { await page.locator(wait).waitFor({ timeout: 40_000 }); } catch (error) {
    await page.screenshot({ path: `${output}/debug-timeout.png` });
    const state = await backend("state"); console.log("state", JSON.stringify({ ...state, jobs: state.jobs.map((job: any) => ({ status: job.status, mode: job.mode, hasCheck: Boolean(job.homeworkCheck) })) }));
    console.log("unmocked", await page.evaluate(() => (window as any).teammatesFixture.unmocked)); throw error;
  }
  await page.waitForTimeout(800);
}

try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    // 01 default, 02 teacher conversation (phone: after the tap), 03 a teammate selected.
    let context = await fresh(width, theme);
    await shot("01-home-teacher", width, theme, "首页默认老师及队友列表", ["老师", "小雨", "Kai", "数学小组"]);
    await toList(); await row("老师").click(); await page.waitForTimeout(300);
    await shot("02-home-teacher-open", width, theme, "打开老师对话", ["老师"]);
    await toList(); await row("小雨").click(); await page.waitForTimeout(300);
    await shot("03-home-teammate", width, theme, "打开小雨对话", ["小雨"]);
    await context.close();

    // 04 a finished check under the teacher's reply.
    context = await fresh(width, theme);
    if (width === 390) await row("老师").click();
    await askTeacher("帮我检查这页作业", "我把这页看完了，下面这几道需要你再看一眼。点一道，我接着给你讲。", DONE, '[data-homework-check="done"]');
    await shot("04-home-check-done", width, theme, "老师查作业完成清单", ["我把这页看完了", "解方程", "三角形"]);
    await context.close();

    // 05 the same reply while the check is still running.
    context = await fresh(width, theme);
    if (width === 390) await row("老师").click();
    await backend("batch-status", { jobId: JOB, status: "running" });
    await askTeacher("帮我检查这页作业", "好的，我在检查这页作业，结果出来后会放在这里。", PENDING, '[data-homework-check="pending"]');
    await shot("05-home-check-pending", width, theme, "老师查作业进行中", ["好的，我在检查这页作业"]);
    await backend("batch-status", { jobId: JOB, status: "needs_reconcile" });
    // A running check is polled every 1.5 seconds, then the page offers a manual retry.
    await page.locator('[data-homework-check="stalled"] button', { hasText: "再查一次" }).waitFor({ timeout: 10_000 });
    const retryText = await page.locator('[data-homework-check="stalled"]').innerText();
    await shot("06-home-check-retry", width, theme, "查作业待核对并显示再查一次", retryText.split("\n").map((line: string) => line.trim()).filter(Boolean));
    await context.close();

    context = await fresh(width, theme);
    if (width === 390) await row("老师").click();
    const longReply = `${Array.from({ length: 48 }, (_, i) => `第 ${i + 1} 步：先写出已知条件，再检查每一步等式是否保持相等。`).join("\n\n")}\n\n长回复已结束。`;
    await askTeacher("请详细讲解这道题", longReply, null, "text=长回复已结束");
    const scroll = page.locator(".msc-home-teacher .msc-conversation-scroll");
    await scroll.evaluate((el: HTMLElement) => { el.scrollTop = (el.scrollHeight - el.clientHeight) * 0.45; el.dispatchEvent(new Event("scroll")); });
    await page.waitForTimeout(300);
    const before = await teacherScroll();
    const beforeText = await visibleTeacherText();
    await shot("07-home-teacher-scroll-before", width, theme, "长老师回复滚至中段，切队友前", beforeText, { before });
    await toList(); await row("小雨").click();
    await toList(); await row("老师").click();
    await page.waitForTimeout(300);
    const after = await teacherScroll();
    await shot("08-home-teacher-scroll-return", width, theme, "长老师回复滚至中段，切小雨再切回老师", await visibleTeacherText(), { before, after });
    if (before.bottomDistance < 100 || Math.abs(after.scrollTop - before.scrollTop) > 20 || after.bottomDistance < 100) {
      failures.push(`${width}/${theme}: teacher scroll changed after teammate switch: ${JSON.stringify({ before, after })}`);
    }
    await context.close();
  }
} finally {
  await browser.close(); await fixture.close();
  await writeFile(`${output}/summary.json`, JSON.stringify({ shots, notes, failures }, null, 2));
  console.log(shots.map(shot => shot.file).join("\n")); console.log(notes.join("\n"));
}
if (failures.length) throw new Error(failures.join("\n"));
