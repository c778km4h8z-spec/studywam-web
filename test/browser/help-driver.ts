// Full production application entry with local synthetic auth/API fixtures only.
// STUDYWAM_PLAYWRIGHT_PATH=/tmp/t7-browser/node_modules/playwright/index.mjs CHROME_PATH=/usr/bin/chromium node --experimental-strip-types test/browser/help-driver.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "vite";
import { accountStorageKey } from "../../src/account/localAccountStorage.ts";

const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const directory = process.env.STUDYWAM_SCREENSHOTS || "docs/verification/t7";
await mkdir(directory, { recursive: true });
const resultPath = `${directory}/browser-results.json`;
const startedAt = new Date().toISOString();
const requestedCases = process.env.STUDYWAM_BROWSER_CASES?.split(",").map(value => value.trim()).filter(Boolean);
const plannedCases = requestedCases?.length || 12;
type CaseResult = { name: string; passed: boolean; checks: string[]; screenshots: string[]; error?: string; browserErrors: string[]; requests?: string[]; observations?: Record<string, unknown> };
const results: CaseResult[] = [];
const failures: { name: string; error: string; screenshot?: string }[] = [];
const ownerA = "notebooks-local-acceptance";
const ownerB = "help-local-account-b";
const keyFor = (owner: string) => accountStorageKey(owner, "help-onboarding-v1");
const origin = "http://127.0.0.1:5197";
const productPaths = ["shared/runtimeFlags.ts", "src/main.tsx", "src/App.tsx", "src/app/AppShell.tsx", "src/app/routeConfig.ts", "src/app/RouteContent.tsx", "src/account/MyPage.tsx",
  "src/copy/help.ts", "src/copy/onboarding.ts", ...(await readdir("src/help")).map(file => `src/help/${file}`)].sort();
async function fingerprint(): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all(productPaths.map(async path => [path, createHash("sha256").update(await readFile(path)).digest("hex")])));
}
const sourceFilesAtStart = await fingerprint();
let browser: any;
let server: Awaited<ReturnType<typeof createServer>> | undefined;
let previous: { attempts?: unknown[] } = {};
try { previous = JSON.parse(await readFile(resultPath, "utf8")); } catch { /* first local run */ }

async function save() {
  const sourceFilesAtResult = await fingerprint();
  const sourceStable = JSON.stringify(sourceFilesAtStart) === JSON.stringify(sourceFilesAtResult);
  const attempt = { startedAt, finishedAt: new Date().toISOString(), revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    revisionMeaning: "HEAD is the working tree base revision; product edits are uncommitted during acceptance. SHA-256 below identifies the actual tested files.",
    sourceFilesAtStart, sourceFilesAtResult, sourceStable,
    command: "STUDYWAM_PLAYWRIGHT_PATH=/tmp/t7-browser/node_modules/playwright/index.mjs CHROME_PATH=/usr/bin/chromium node --experimental-strip-types test/browser/help-driver.ts",
    browser: browser ? await browser.version() : "Chromium", fixture: "real src/main.tsx; local auth replacement and synthetic API only; all remote network blocked",
    complete: results.length === plannedCases, plannedCases, requestedCases: requestedCases || "all",
    passed: failures.length === 0 && results.length === plannedCases && sourceStable, passedCases: results.filter(result => result.passed).length, totalCases: results.length,
    checks: results.reduce((total, result) => total + result.checks.length, 0), failures, cases: results };
  await writeFile(resultPath, `${JSON.stringify({ latest: attempt, attempts: [...(previous.attempts || []), attempt] }, null, 2)}\n`);
}

async function startServer(enabled: boolean) {
  process.env.VITE_HELP_CENTER_ENABLED = String(enabled);
  server = await createServer({
    server: { host: "127.0.0.1", port: 5197, strictPort: true, hmr: false },
    plugins: [{ name: "help-acceptance-fixture", enforce: "pre",
      transformIndexHtml: { order: "pre", handler: html => html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/help-bootstrap.ts"') },
      transform(_code, id) {
        if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) return 'export {supabase,isSupabaseConfigured,authRedirectUrl} from "/test/browser/help-auth.ts";';
        return null;
      },
    }],
  });
  await server.listen();
}

async function runCase(name: string, viewport: { width: number; height: number }, body: (page: any, record: CaseResult) => Promise<void>, reducedMotion: "reduce" | "no-preference" = "no-preference") {
  if (requestedCases && !requestedCases.includes(name)) return;
  const context = await browser.newContext({ viewport, reducedMotion });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const record: CaseResult = { name, passed: false, checks: [], screenshots: [], browserErrors: [] };
  page.on("pageerror", (error: Error) => record.browserErrors.push(error.message));
  page.on("console", (message: any) => { if (message.type() === "error") record.browserErrors.push(message.text()); });
  await context.route("**/*", async (route: any) => {
    const request = new URL(route.request().url());
    if (request.origin === origin || ["data:", "blob:"].includes(request.protocol)) return route.continue();
    record.browserErrors.push(`Blocked remote resource: ${request.origin}${request.pathname}`);
    return route.abort();
  });
  try {
    await body(page, record);
    assert.deepEqual(record.browserErrors, [], "No application or console errors");
    record.checks.push("no application/console errors or remote requests");
    record.requests = await page.evaluate(() => (window as any).fixtureHelp?.requests || []);
    assert.equal(await page.evaluate(() => (window as any).fixtureHelp?.feedbackSubmissions || 0), 0);
    record.checks.push("existing feedback read only; no feedback write");
    record.passed = true;
  } catch (error) {
    record.error = error instanceof Error ? error.stack || error.message : String(error);
    const file = `${name}-failure.png`;
    await page.screenshot({ path: `${directory}/${file}`, fullPage: true }).catch(() => {});
    failures.push({ name, error: record.error, screenshot: file });
    console.error(JSON.stringify({ name, failed: record.error, browserErrors: record.browserErrors }));
  } finally {
    results.push(record);
    console.log(JSON.stringify({ name, passed: record.passed, checks: record.checks.length }));
    await context.close();
    await save();
  }
}

async function screenshot(page: any, record: CaseResult, file: string) {
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: `${directory}/${file}`, fullPage: true });
  record.screenshots.push(file);
}
async function noOverflow(page: any, record: CaseResult, label: string) {
  const dimensions = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, body: document.body.scrollWidth,
    containers: Array.from(document.querySelectorAll<HTMLElement>(".help-page,.help-onboarding-dialog,.msc-nav-drawer")).map(element => ({ width: element.clientWidth, scroll: element.scrollWidth })) }));
  assert.ok(dimensions.scroll <= dimensions.width + 1 && dimensions.body <= dimensions.width + 1 && dimensions.containers.every((container: { width: number; scroll: number }) => container.scroll <= container.width + 1), `${label}: ${JSON.stringify(dimensions)}`);
  record.checks.push(`${label}: no horizontal overflow`);
}
async function guideClosed(page: any) { await page.locator(".help-onboarding-dialog").waitFor({ state: "detached" }); }
async function headingVisible(page: any, record: CaseResult, label: string) {
  const bounds = await page.locator(".help-onboarding-step h2").evaluate((heading: HTMLElement) => {
    const dialog = heading.closest<HTMLElement>(".help-onboarding-dialog")!;
    const titleRect = heading.getBoundingClientRect();
    const dialogRect = dialog.getBoundingClientRect();
    return { titleTop: titleRect.top, titleBottom: titleRect.bottom, dialogTop: dialogRect.top, dialogBottom: dialogRect.bottom, scrollTop: dialog.scrollTop };
  });
  assert.ok(bounds.titleTop >= bounds.dialogTop && bounds.titleBottom <= bounds.dialogBottom, `${label}: ${JSON.stringify(bounds)}`);
  record.checks.push(`${label}: new heading visible inside dialog after step change`);
  record.observations ||= {};
  const headingViews = (record.observations.headingViews ||= []) as unknown[];
  headingViews.push({ label, ...bounds });
}
async function assertStatus(page: any, record: CaseResult, owner: string, status: string) {
  assert.equal(await page.evaluate((key: string) => JSON.parse(localStorage.getItem(key) || "null")?.status, keyFor(owner)), status);
  record.checks.push(`per-account ${owner} preference is ${status}`);
}
async function drawer(page: any, record: CaseResult, locale: string, file?: string) {
  await page.locator(".msc-mobile-menu").click();
  await page.locator(".msc-nav-drawer").waitFor();
  assert.equal(await page.locator(".msc-nav-drawer .help-sidebar-link").count(), 1);
  await noOverflow(page, record, "mobile drawer");
  if (file) await screenshot(page, record, file);
  await page.locator(".msc-nav-drawer .help-sidebar-link").click();
  await page.locator(".msc-nav-drawer").waitFor({ state: "detached" });
  await page.locator(".help-page h1").waitFor();
  assert.equal(new URL(page.url()).pathname, "/help");
  assert.ok(await page.evaluate(() => !document.activeElement?.closest(".msc-nav-drawer")));
  record.checks.push(`${locale}: mobile drawer help entry navigates, dismisses drawer and releases focus`);
  await page.locator(".msc-mobile-menu").click();
  await page.locator(".msc-nav-drawer").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".msc-nav-drawer").waitFor({ state: "detached" });
  assert.ok(await page.locator(".msc-mobile-menu").evaluate((element: HTMLElement) => element === document.activeElement));
  record.checks.push(`${locale}: mobile drawer Escape restores menu focus`);
}

try {
  await startServer(true);
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  for (const locale of ["zh", "en"]) for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    const name = `${locale}-${width}-${theme}`;
    const url = (path: string, more = "") => `${origin}${path}?ordinary=1&gift=unavailable&locale=${locale}&theme=${theme}${more}`;
    await runCase(name, { width, height: 950 }, async (page, record) => {
      await page.goto(url("/help", "&signedout=1"));
      await page.locator(".help-page h1").waitFor();
      assert.equal(await page.locator(".msc-app").getAttribute("data-theme"), theme);
      assert.equal(await page.locator(".help-onboarding-dialog").count(), 0);
      assert.equal(await page.locator(".help-sections > section").count(), 11);
      assert.equal(await page.locator('.help-page a[href="/account#feedback"]').count(), 1);
      assert.equal(await page.locator(".help-page details").count() > 0, true);
      await page.locator(".help-page summary").first().click();
      assert.ok(await page.locator(".help-page details").first().getAttribute("open") !== null);
      await page.locator(".help-page summary").first().click();
      await page.locator('.help-contents a[href="#help-data"]').click();
      assert.equal(new URL(page.url()).hash, "#help-data");
      await screenshot(page, record, `help-data-${name}.png`);
      if ((locale === "en" && width === 1280 && theme === "day") || (locale === "zh" && width === 390 && theme === "night")) {
        await page.locator('.help-contents a[href="#help-platforms"]').click();
        assert.equal(new URL(page.url()).hash, "#help-platforms");
        await screenshot(page, record, `help-platforms-${name}.png`);
      }
      await page.evaluate(() => {
        history.replaceState({}, "", location.pathname + location.search);
        scrollTo(0, 0);
        for (const element of document.querySelectorAll(".msc-page,.msc-main-column")) element.scrollTo(0, 0);
      });
      await noOverflow(page, record, "public help");
      await screenshot(page, record, `help-public-${name}.png`);
      record.checks.push("signed-out help reads all 9 sections; FAQ disclosure, data anchor and existing feedback link work");
      if (width === 390) {
        await drawer(page, record, locale, `help-public-drawer-${name}.png`);
        await page.locator(".msc-mobile-menu").click();
        await page.locator(".msc-nav-drawer-foot .msc-btn").click();
        await page.locator(".paper-auth-page,.swam-card").first().waitFor();
        assert.equal(new URL(page.url()).pathname, "/");
        assert.equal(await page.locator(".msc-nav-drawer").count(), 0);
        record.checks.push("public mobile drawer New problem reaches existing sign-in flow");
        await page.goto(url("/help", "&signedout=1"));
        await page.locator(".help-page h1").waitFor();
        await page.locator(".msc-mobile-menu").click();
        await page.locator(".msc-nav-search").click();
        await page.locator(".paper-auth-page,.swam-card").first().waitFor();
        assert.equal(new URL(page.url()).pathname, "/history");
        assert.equal(await page.locator(".msc-nav-drawer").count(), 0);
        record.checks.push("public mobile drawer Search reaches existing sign-in flow");
      }

      await page.goto(url("/help"));
      await page.locator(".help-onboarding-dialog").waitFor();
      assert.ok(await page.locator(".help-onboarding-dialog").evaluate((element: HTMLElement) => element.contains(document.activeElement)));
      record.checks.push("first signed-in visit opens accessible guide");
      const guideMotion = await page.evaluate(() => {
        const layer = document.querySelector<HTMLElement>(".help-onboarding-layer")!;
        const step = document.querySelector<HTMLElement>(".help-onboarding-step")!;
        return { backdropFilter: getComputedStyle(layer).backdropFilter, animations: step.getAnimations().map(animation => {
          const effect = animation.effect as KeyframeEffect;
          return { duration: effect.getTiming().duration, properties: [...new Set(effect.getKeyframes().flatMap(frame => Object.keys(frame)))].sort() };
        }) };
      });
      assert.equal(guideMotion.backdropFilter, "none");
      assert.ok(guideMotion.animations.length > 0 && guideMotion.animations.every((animation: { duration: number | string; properties: string[] }) =>
        typeof animation.duration === "number" && animation.duration <= 240 && animation.properties.every(property => ["offset", "computedOffset", "easing", "composite", "opacity", "transform"].includes(property))), JSON.stringify(guideMotion));
      record.observations = { guideMotion };
      record.checks.push("guide animations stay at <=240ms with opacity/transform only; no backdrop blur");
      for (let step = 1; step <= 4; step++) {
        await page.locator(".help-onboarding-progress").filter({ hasText: locale === "zh" ? `第 ${step} / 4 步` : `Step ${step} of 4` }).waitFor();
        await headingVisible(page, record, `guide step ${step}`);
        await noOverflow(page, record, `guide step ${step}`);
        await screenshot(page, record, `guide-step${step}-${name}.png`);
        if (step === 2) {
          assert.equal(await page.locator(".help-onboarding-nodes").count(), 0);
          await page.locator(".help-onboarding-step h2").filter({ hasText: locale === "zh" ? "老师是谁" : "Who is the teacher?" }).waitFor();
          record.checks.push("teacher explanation replaces the node examples");
          await page.locator(".help-onboarding-previous").click();
          await page.locator(".help-onboarding-progress").filter({ hasText: locale === "zh" ? "第 1 / 4 步" : "Step 1 of 4" }).waitFor();
          await page.locator(".help-onboarding-next").click();
          record.checks.push("Back preserves guide navigation");
        }
        await page.locator(".help-onboarding-next").click();
      }
      await guideClosed(page);
      await assertStatus(page, record, ownerA, "completed");
      assert.equal(new URL(page.url()).pathname, "/help");
      await noOverflow(page, record, "signed-in help");
      await screenshot(page, record, `help-signedin-${name}.png`);
      await page.reload();
      await page.locator(".help-page h1").waitFor();
      assert.equal(await page.locator(".help-onboarding-dialog").count(), 0);
      record.checks.push("completed guide does not repeat after reload");

      await page.locator('.help-page a[href="/account#feedback"]').click();
      await page.waitForFunction(() => document.activeElement?.id === "feedback-message");
      assert.equal(new URL(page.url()).hash, "#feedback");
      record.checks.push("help feedback action opens existing account panel and focuses its textarea");
      const reopen = page.locator(".help-onboarding-reopen");
      await reopen.click();
      await page.locator(".help-onboarding-dialog").waitFor();
      const skip = page.locator(".help-onboarding-skip");
      const next = page.locator(".help-onboarding-next");
      await next.focus();
      await page.keyboard.press("Tab");
      assert.ok(await skip.evaluate((element: HTMLElement) => element === document.activeElement));
      await page.keyboard.press("Shift+Tab");
      assert.ok(await next.evaluate((element: HTMLElement) => element === document.activeElement));
      record.checks.push("guide traps forward/backward keyboard focus at its boundary");
      await page.keyboard.press("Escape");
      await guideClosed(page);
      assert.ok(await reopen.evaluate((element: HTMLElement) => element === document.activeElement));
      await assertStatus(page, record, ownerA, "skipped");
      record.checks.push("account reopen starts step 1; Escape skips and restores trigger focus");
      await reopen.click();
      await skip.click();
      await guideClosed(page);
      await assertStatus(page, record, ownerA, "skipped");
      record.checks.push("explicit Skip guide control works");
      if (width === 390) {
        await drawer(page, record, locale, `help-signedin-drawer-${name}.png`);
        await page.locator('.help-intro a[href="/account"]').click();
        await page.locator(".help-onboarding-account").waitFor();
      }
      assert.equal(await page.locator('.help-onboarding-account a[href="/help"]').count(), 1);
      await page.locator('.help-onboarding-account a[href="/help"]').click();
      await page.locator(".help-page h1").waitFor();
      record.checks.push("account help action reaches /help without losing the shell");
    });
  }

  await runCase("account-isolation", { width: 1280, height: 950 }, async (page, record) => {
    await page.goto(`${origin}/help?ordinary=1&gift=unavailable&locale=en&theme=day`);
    await page.locator(".help-onboarding-dialog").waitFor();
    await page.locator(".help-onboarding-next").click();
    await page.evaluate((owner: string) => (window as any).switchFixtureOwner(owner), ownerB);
    await page.locator(".help-onboarding-progress").filter({ hasText: "Step 1 of 4" }).waitFor();
    assert.equal(await page.evaluate((key: string) => localStorage.getItem(key), keyFor(ownerA)), null);
    await page.locator(".help-onboarding-skip").click();
    await guideClosed(page);
    await assertStatus(page, record, ownerB, "skipped");
    await page.evaluate((owner: string) => (window as any).switchFixtureOwner(owner), ownerA);
    await page.locator(".help-onboarding-progress").filter({ hasText: "Step 1 of 4" }).waitFor();
    for (let step = 1; step <= 4; step++) await page.locator(".help-onboarding-next").click();
    await guideClosed(page);
    await assertStatus(page, record, ownerA, "completed");
    await page.evaluate((owner: string) => (window as any).switchFixtureOwner(owner), ownerB);
    await page.waitForFunction((key: string) => JSON.parse(localStorage.getItem(key) || "null")?.status === "skipped", keyFor(ownerB));
    assert.equal(await page.locator(".help-onboarding-dialog").count(), 0);
    await page.reload();
    await page.locator(".help-page h1").waitFor();
    assert.equal(await page.locator(".help-onboarding-dialog").count(), 0);
    await assertStatus(page, record, ownerA, "completed");
    await assertStatus(page, record, ownerB, "skipped");
    record.checks.push("switching accounts mid-guide resets progress; A/B choices remain isolated through switch and reload");
    await page.evaluate(() => (window as any).switchFixtureOwner(null));
    await page.locator(".help-page h1").waitFor();
    assert.equal(await page.locator(".help-onboarding-dialog").count(), 0);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes("help-onboarding-v1") && !key.startsWith("studywam-account-v1:")).length), 0);
    record.checks.push("signed-out help writes no anonymous guide preference");
  });

  await runCase("reduced-motion-and-200-percent-text", { width: 390, height: 950 }, async (page, record) => {
    await page.goto(`${origin}/help?ordinary=1&gift=unavailable&locale=en&theme=night`);
    await page.locator(".help-onboarding-dialog").waitFor();
    const motion = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(".help-onboarding-layer,.help-onboarding-dialog,.help-onboarding-step")).map(element => ({
      animation: getComputedStyle(element).animationName, transition: getComputedStyle(element).transitionDuration,
    })));
    assert.ok(motion.every((value: { animation: string; transition: string }) => value.animation === "none" && value.transition === "0s"), JSON.stringify(motion));
    record.observations = { reducedMotion: motion, textScaling: "Each scoped element's measured font size doubled; all newly mounted steps rechecked." };
    record.checks.push("prefers-reduced-motion disables all guide animations/transitions");
    for (let step = 1; step <= 4; step++) {
      await page.locator(".help-onboarding-progress").filter({ hasText: `Step ${step} of 4` }).waitFor();
      await page.evaluate(() => {
        const selector = ".help-page :is(p,h1,h2,a,summary),.help-onboarding-dialog :is(p,h2,button,.msc-node-label),.help-onboarding-account :is(p,h2,a,button)";
        const sizes = Array.from(document.querySelectorAll<HTMLElement>(selector)).map(element => ({ element,
          size: Number(element.dataset.qaBaseFont || parseFloat(getComputedStyle(element).fontSize)) }));
        for (const { element, size } of sizes) {
          element.dataset.qaBaseFont = String(size);
          element.style.setProperty("font-size", `${size * 2}px`, "important");
        }
      });
      await headingVisible(page, record, `390 guide step ${step} at 200% text`);
      await screenshot(page, record, `guide-200-percent-heading-step${step}-en-390-night.png`);
      await noOverflow(page, record, `390 guide step ${step} at 200% text`);
      await page.locator(".help-onboarding-next").scrollIntoViewIfNeeded();
      assert.ok(await page.locator(".help-onboarding-next").isVisible());
      if (step === 2) await screenshot(page, record, "guide-200-percent-en-390-night.png");
      await page.locator(".help-onboarding-next").click();
    }
    await guideClosed(page);
    await noOverflow(page, record, "390 help at 200% text");
    await screenshot(page, record, "help-200-percent-en-390-night.png");
    record.checks.push("200% text preserves guide controls and help content at 390px");
  }, "reduce");

  await server?.close();
  await startServer(false);
  for (const width of [1280, 390]) await runCase(`flag-off-${width}`, { width, height: 950 }, async (page, record) => {
    await page.goto(`${origin}/help?ordinary=1&gift=unavailable&locale=en&theme=day&signedout=1`);
    await page.locator(".paper-auth-page,.swam-card").first().waitFor();
    assert.equal(await page.locator(".help-page,.help-onboarding-dialog,.help-sidebar-link").count(), 0);
    record.checks.push("flag off: signed-out /help retains existing auth flow");
    await page.goto(`${origin}/account?ordinary=1&gift=unavailable&locale=en&theme=day`);
    await page.locator(".my-page").waitFor();
    assert.equal(await page.locator(".help-onboarding-dialog,.help-onboarding-account,.help-sidebar-link").count(), 0);
    const routes = await page.evaluate(async () => {
      const module = await import("/src/app/routeConfig.ts" as string);
      return module.ROUTE_CONFIG.map((route: { path: string }) => route.path);
    });
    assert.ok(!routes.includes("/help"));
    await noOverflow(page, record, "flag off account");
    await screenshot(page, record, `flag-off-account-${width}.png`);
    record.checks.push("flag off: no registered /help route, guide or account/sidebar entry");
  });
} finally {
  await save();
  await browser?.close();
  await server?.close();
}
assert.equal(failures.length, 0, `${failures.length} browser acceptance case(s) failed; see ${resultPath}`);
assert.equal(results.length, plannedCases, "All requested browser cases executed");
assert.deepEqual(await fingerprint(), sourceFilesAtStart, "Tested product sources remain unchanged throughout the browser run");
