import { createServer } from "vite";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";

// D1-3 批改渲染：真实浏览器里验证「不压字、不丢标记」（docs/POLISH_2026-10-31_PLAN.md §6）。
// 用法：node --experimental-strip-types test/browser/annotation-marks-driver.ts [截图目录]
// 用环境里预装的 Playwright（require 可解析，ESM import 不行）。
const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.argv[2] ?? "design-drafts/browser";
await mkdir(shots, { recursive: true });
process.env.VITE_ANNOTATION_MARKS = "true";
const vite = await createServer({ server: { port: 5199, strictPort: true }, logLevel: "silent" });
await vite.listen();
const browser = await chromium.launch();
let failures = 0;

const inspect = () => {
  const hit = (a: DOMRect | any, b: any, pad = 0) => a.left < b.right - pad && a.right > b.left + pad && a.top < b.bottom - pad && a.bottom > b.top + pad;
  const paper = document.querySelector(".msc-marked-paper");
  if (!paper) return { error: "没有作业纸" };
  const glyphs: { left: number; right: number; top: number; bottom: number; c: string }[] = [];
  const walker = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentElement?.closest(".katex-mathml") ? 2 : 1) });
  const range = document.createRange();
  while (walker.nextNode()) {
    const node = walker.currentNode as Text; const v = node.nodeValue ?? "";
    for (let i = 0; i < v.length; i++) {
      if (/\s/.test(v[i])) continue;
      range.setStart(node, i); range.setEnd(node, i + 1);
      const b = range.getBoundingClientRect();
      if (b.width && b.height) glyphs.push({ left: b.left + 1, right: b.right - 1, top: b.top + 3, bottom: b.bottom - 3, c: v[i] });
    }
  }
  const sheet = paper.parentElement!;
  const els = [...sheet.querySelectorAll(".msc-mark-badge, .msc-mark-insert")].map(e => ({ r: e.getBoundingClientRect(), name: (e.classList.contains("msc-mark-badge") ? "编号" : "补写") + e.textContent }));
  const ticks = [...sheet.querySelectorAll('path[data-part="tick"]')];
  const tickGroups = new Map<Element, DOMRect>();
  ticks.forEach(t => { const g = t.parentElement!, r = t.getBoundingClientRect(), o = tickGroups.get(g); tickGroups.set(g, o ? new DOMRect(Math.min(o.left, r.left), Math.min(o.top, r.top), Math.max(o.right, r.right) - Math.min(o.left, r.left), Math.max(o.bottom, r.bottom) - Math.min(o.top, r.top)) : r); });
  tickGroups.forEach((r) => els.push({ r, name: "勾叉" }));
  const points: { x: number; y: number }[] = [];
  sheet.querySelectorAll('path[data-part="line"]').forEach(p => {
    const path = p as SVGPathElement, m = path.getScreenCTM()!, len = path.getTotalLength();
    for (let s = 0; s <= len; s += 2) { const q = path.getPointAtLength(s).matrixTransform(m); points.push({ x: q.x, y: q.y }); }
  });
  const bad: string[] = [];
  els.forEach((e, i) => {
    glyphs.forEach(g => { if (hit(e.r, g, 0.5)) bad.push(`${e.name} 压字「${g.c}」`); });
    els.forEach((f, k) => { if (k > i && hit(e.r, f.r, 0.5)) bad.push(`${e.name} 与 ${f.name} 重叠`); });
    if (e.name !== "勾叉" && points.some(q => q.x > e.r.left + 1 && q.x < e.r.right - 1 && q.y > e.r.top + 1 && q.y < e.r.bottom - 1)) bad.push(`${e.name} 压笔画`);
  });
  const sheetBox = sheet.getBoundingClientRect();
  els.forEach(e => { if (e.r.left < sheetBox.left - 0.5 || e.r.right > sheetBox.right + 0.5) bad.push(`${e.name} 出界`); });
  const refs = [...document.querySelectorAll(".msc-marked-para.is-ref")].map(p => p.getAttribute("data-mark-ref"));
  const badges = [...sheet.querySelectorAll(".msc-mark-badge")].map(b => b.textContent);
  const groups = sheet.querySelectorAll(".msc-mark-strokes").length;
  const raw = document.body.textContent ?? "";
  if (raw.includes("study-marks") || raw.includes("[[mark:")) bad.push("露出了批改代码");
  return { bad, refs, badges, groups, inserts: sheet.querySelectorAll(".msc-mark-insert").length, ticks: tickGroups.size };
};

const expected = { chem: { marks: 4, inserts: 1, ticks: 1 }, math: { marks: 3, inserts: 0, ticks: 1 } } as const;
for (const scene of ["chem", "math"] as const) for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
  const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
  const errors: string[] = [];
  page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.goto(`http://localhost:5199/test/browser/annotation-marks.html?scene=${scene}&theme=${theme}`);
  await page.waitForSelector(".msc-mark-badge", { timeout: 20_000 });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  const r: any = await page.evaluate(inspect);
  const want = expected[scene];
  const problems = [...(r.bad ?? [r.error]), ...errors];
  if (r.badges?.length !== want.marks) problems.push(`编号 ${r.badges?.length}/${want.marks}`);
  if (r.groups !== want.marks) problems.push(`笔画组 ${r.groups}/${want.marks}`);
  if (r.inserts !== want.inserts) problems.push(`补写 ${r.inserts}/${want.inserts}`);
  if (r.ticks !== want.ticks) problems.push(`勾叉 ${r.ticks}/${want.ticks}`);
  if (r.refs?.length !== want.marks) problems.push(`回复编号段落 ${r.refs?.length}/${want.marks}`);
  const label = `${scene} ${width} ${theme}`;
  console.log(`${label}: ${problems.length ? "失败 " + JSON.stringify(problems) : "通过"}`);
  if (problems.length) failures++;
  const sheet = page.locator(".msc-marked-sheet");
  await sheet.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/${scene}-${width}-${theme}.png`, fullPage: true });
  await page.close();
}

// 流式：逐段讲出来时，讲到哪处才画哪处；讲完后同样零遮挡、零丢失。
for (const width of [1280, 390]) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(`http://localhost:5199/test/browser/annotation-marks.html?scene=chem&stream=1`);
  await page.waitForSelector(".msc-marked-para.is-ref", { timeout: 20_000 });
  const mid: any = await page.evaluate(inspect);
  const midOk = mid.badges.length === mid.refs.length && mid.badges.length < 4 && !mid.bad.length;
  await page.waitForFunction(() => (window as any).__streamDone === true, null, { timeout: 30_000 });
  await page.waitForTimeout(1200);
  const end: any = await page.evaluate(inspect);
  const endOk = end.badges.length === 4 && !end.bad.length;
  console.log(`流式 ${width}: 中途讲到 ${mid.refs.length} 段、画了 ${mid.badges.length} 处${midOk ? "" : " ✗ " + JSON.stringify(mid.bad)}；讲完 ${end.badges.length} 处 ${endOk ? "通过" : "失败 " + JSON.stringify(end.bad)}`);
  if (!midOk || !endOk) failures++;
  await page.close();
}
// D1-4：点编号弹出这一处的操作，弹层完整落在屏幕内（手机宽度也是）。
for (const width of [1280, 390]) {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  await page.goto(`http://localhost:5199/test/browser/annotation-marks.html?scene=chem`);
  await page.waitForSelector(".msc-mark-badge", { timeout: 20_000 });
  for (const n of ["1", "4"]) {
    await page.locator(".msc-mark-badge", { hasText: n }).first().click();
    const box = await page.locator(".msc-mark-actions").boundingBox();
    const ok = Boolean(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= 800);
    console.log(`弹层 ${width} 第 ${n} 处: ${ok ? "通过" : "失败 " + JSON.stringify(box)}`);
    if (!ok) failures++;
    await page.screenshot({ path: `${shots}/popover-${width}-${n}.png` });
    await page.keyboard.press("Escape");
  }
  await page.close();
}
await browser.close();
await vite.close();
console.log(failures ? `共 ${failures} 项失败` : "全部通过");
process.exit(failures ? 1 : 0);
