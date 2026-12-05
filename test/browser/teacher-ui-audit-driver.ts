/** Teacher UI audit screenshots (docs/TEACHER_UNIFY_PLAN.md §5). Ask the user before running; one approval covers one run.
 * node --experimental-strip-types test/browser/teacher-ui-audit-driver.ts
 * Output: STUDYWAM_TEACHER_UI_OUTPUT (default /tmp/studywam-teacher-ui). Screenshots are not committed. */
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "vite";

const playwright: any = process.env.STUDYWAM_PLAYWRIGHT_PATH
  ? await import(process.env.STUDYWAM_PLAYWRIGHT_PATH)
  : createRequire(import.meta.url)("playwright");
const out = process.env.STUDYWAM_TEACHER_UI_OUTPUT || "/tmp/studywam-teacher-ui";
const ORIGIN = "http://127.0.0.1:5231";
await mkdir(out, { recursive: true });

const server = await createServer({
  envFile: false,
  define: {
    "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://synthetic-acceptance.supabase.invalid"),
    "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_synthetic_acceptance_not_a_credential"),
  },
  cacheDir: "/tmp/studywam-teacher-ui-vite-cache",
  server: { host: "127.0.0.1", port: 5231, strictPort: true, hmr: false, fs: { allow: [process.cwd(), realpathSync("node_modules")] } },
  plugins: [{
    name: "teacher-ui-audit", enforce: "pre",
    transformIndexHtml: { order: "pre", handler: (html: string) => html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/teacher-ui-audit-bootstrap.ts"') },
    transform(_code: string, id: string) {
      if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) return 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/a4-app-auth.ts";';
      return null;
    },
  }],
});
await server.listen();

/** A synthetic explain result: three annotated sentences, one wrong sign. */
function explainReply(student: string): string {
  const sentences = ["我先把式子配方成 $y=(x-2)^2-1$。", "所以顶点是 $(2,1)$。", "因为 $a>0$，开口向上。"];
  const at = (part: string) => ({ quote: part, start: student.indexOf(part), end: student.indexOf(part) + part.length });
  return JSON.stringify({
    verdict: "配方是对的，但顶点纵坐标符号写反了：$(x-2)^2-1$ 的顶点是 $(2,-1)$。",
    correct: ["配方步骤正确，得到 $y=(x-2)^2-1$。", "能用 $a>0$ 判断开口方向。"],
    missed: ["顶点式 $y=a(x-h)^2+k$ 中顶点是 $(h,k)$，这里 $k=-1$。", "没有说明为什么要配方。", "最后没有回代检验。"],
    next: "重新说一遍：顶点式里的 $k$ 为什么是 $-1$。",
    score: { earned: 2, total: 4 },
    annotations: [
      { ...at(sentences[0]), comment: "配方正确。", kind: "strength" },
      { ...at(sentences[1]), comment: "纵坐标应为 $-1$。", kind: "correction" },
      { ...at(sentences[2]), comment: "可以补一句：开口向上说明顶点是最低点。", kind: "suggestion" },
    ],
    takeaway: "顶点是 $(h,k)$，注意 $k$ 的符号。",
  });
}

/** Visible clickable things in the main area (collapsed <details> content excluded). */
function visibleControls(page: any): Promise<string[]> {
  return page.evaluate(() => {
    const main = document.querySelector("main") || document.body;
    return [...main.querySelectorAll<HTMLElement>("button, summary, input, textarea, a[href]")].filter(el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("details:not([open]) > :not(summary)");
    }).map(el => (el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40));
  });
}

/** Screenshot the tallest inner scroller step by step (the app scrolls inside the page, so fullPage misses content). */
async function scrollShots(page: any, name: string): Promise<number> {
  const box = await page.evaluate(() => {
    const candidates = [...document.querySelectorAll<HTMLElement>("*")]
      .filter(el => el.scrollHeight > el.clientHeight + 4 && /(auto|scroll)/.test(getComputedStyle(el).overflowY));
    const target = candidates.sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || document.scrollingElement as HTMLElement;
    document.querySelectorAll("[data-audit-scroller]").forEach(el => el.removeAttribute("data-audit-scroller"));
    target.setAttribute("data-audit-scroller", "1");
    return { scrollHeight: target.scrollHeight, clientHeight: target.clientHeight };
  });
  const steps = Math.max(1, Math.min(8, Math.ceil(box.scrollHeight / (box.clientHeight * 0.85))));
  for (let index = 0; index < steps; index++) {
    await page.evaluate((top: number) => { document.querySelector<HTMLElement>("[data-audit-scroller]")!.scrollTop = top; }, Math.round(index * box.clientHeight * 0.85));
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${out}/${name}-${index + 1}.png` });
  }
  return steps;
}

const browser = await playwright.chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const report: Record<string, unknown>[] = [];
try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    const tag = `${width}-${theme}`;
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, serviceWorkers: "block", hasTouch: width === 390, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(45_000);
    const errors: string[] = [], external: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await context.route("**/*", async (route: any) => {
      if (new URL(route.request().url()).origin === ORIGIN) await route.continue();
      else { external.push(route.request().url()); await route.abort(); }
    });
    const go = async (path: string) => {
      await page.goto(`${ORIGIN}${path}?theme=${theme}&locale=zh`, { timeout: 90_000 });
      await page.locator(".msc-app").waitFor({ timeout: 90_000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(600);
    };
    const entry: Record<string, unknown> = { tag };

    await go("/explain");
    if (width === 390) {
      await page.locator(".msc-mobile-menu").click();
      await page.locator(".msc-nav-drawer").waitFor();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${out}/${tag}-01-nav.png` });
      entry.nav = await page.locator(".msc-nav-drawer .msc-sidebar-nav button").allInnerTexts();
      await page.keyboard.press("Escape");
      await page.locator(".msc-nav-drawer").waitFor({ state: "detached" });
    } else {
      await page.screenshot({ path: `${out}/${tag}-01-nav.png` });
      entry.nav = await page.locator(".msc-desktop-sidebar .msc-sidebar-nav button").allInnerTexts();
    }
    await page.screenshot({ path: `${out}/${tag}-02-explain-draft.png` });

    const toggle = page.locator(".msc-problem-bar-toggle-button");
    if (await toggle.count() && await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
    await page.locator("#explain-problem-input").fill("已知 $y=x^2-4x+3$，求顶点坐标并说明开口方向。");
    const student = "我先把式子配方成 $y=(x-2)^2-1$。所以顶点是 $(2,1)$。因为 $a>0$，开口向上。";
    await page.locator(".msc-explanation-input").fill(student);
    await page.evaluate((text: string) => (window as any).auditFixture.scenarios.push({ text }), explainReply(student));
    await page.locator(".msc-session-primary").click();
    await page.waitForFunction(() => (window as any).auditFixture.requests.length > 0);
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${out}/${tag}-03-explain-result.png` });
    entry.explainControls = await visibleControls(page);
    for (const selector of ["details.paper-explain-feedback-details", "details.paper-explain-followup"]) {
      const details = page.locator(selector);
      if (await details.count() && !await details.evaluate((el: HTMLDetailsElement) => el.open)) await details.locator("summary").first().click();
    }
    await page.waitForTimeout(300);
    entry.explainExpandedControls = await visibleControls(page);
    entry.verdictShownTimes = await page.evaluate(() => (document.querySelector("main")?.textContent || "").split("顶点纵坐标符号写反了").length - 1);
    entry.explainShots = await scrollShots(page, `${tag}-04-explain-expanded`);

    await go("/review");
    await page.locator(".msc-review-page").waitFor();
    entry.reviewControls = await visibleControls(page);
    entry.reviewShots = await scrollShots(page, `${tag}-05-review`);
    const start = page.locator(".msc-review-start button");
    if (await start.count()) {
      await start.click();
      await page.waitForTimeout(1500);
      entry.afterStartPath = new URL(page.url()).pathname;
      entry.afterStartHighlighted = await page.locator('.msc-sidebar-nav [aria-current="page"]').allInnerTexts();
      await page.screenshot({ path: `${out}/${tag}-06-review-started.png` });
      entry.reviewStartedControls = await visibleControls(page);
    }

    entry.errors = errors;
    entry.external = external;
    entry.unmocked = await page.evaluate(() => (window as any).auditFixture?.unmocked || []);
    report.push(entry);
    await context.close();
  }
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.map(entry => ({ tag: entry.tag, errors: (entry.errors as string[]).length, external: (entry.external as string[]).length,
    explainControls: (entry.explainExpandedControls as string[]).length, verdictShownTimes: entry.verdictShownTimes, afterStartHighlighted: entry.afterStartHighlighted })), null, 1));
} finally {
  await browser.close();
  await server.close();
}
