/**
 * Overlay-open screenshots (docs/SMOOTHNESS_CODEX_HANDOFF.md v2-shots). Synthetic account, local fixture only.
 * Sibling of smooth-shots-driver.ts: the 60 standard shots never open a drawer or dialog, so this opens each one in the
 * full app and captures it, 390x844 / 1280x860 x day / night, file name `<width>-<theme>-<name>.png`.
 *
 *   SMOOTH_BASE=http://127.0.0.1:5701 node --experimental-strip-types --no-warnings test/browser/overlay-shots-driver.ts shoot <dir>
 *   ... overlay-shots-driver.ts compare <dirA> <dirB>      # same output as smooth-shots-driver.ts compare
 *   ... overlay-shots-driver.ts try <name> [width]         # debug: open one overlay, print the result, shoot to <tmpdir>
 *
 * Captured (width): nav-drawer (both; the sidebar is a drawer at 1280 too), composer-tools-sheet (390 only: the "+" is phone-only),
 *   action-menu (both), notebook-modal (both), mates-limit (both), image-lightbox (both, when the fixture opens it).
 * Not captured, and why (fixture has no real data / server or the build flag is off):
 *   - confirm-dialog (.msc-confirm-dialog): only appears when Stop is pressed on a paid, non-admin account; the fixture
 *     account runs without that confirmation, Stop acts at once.
 *   - review-source-dialog: needs a build with VITE_REVIEW_CARDS_ENABLED=true plus a seeded review card with a source;
 *     the shared fixture build does not set the flag (setting it would change the 60 standard shots).
 *   - marked-sheet: needs a server annotation result (and the annotation flag) on a student turn.
 *   - notebook-study-modal, material-modal: need a notebook with entries, materials and a study request answered by the server.
 *   - room-drawer: needs a multiplayer room (server); /api/multiplayer-rooms returns none.
 *   - reply-quote-sheet: build-time flag off in the fixture build (selectedReplyEnabled(import.meta.env)).
 *   - history-prune: ?smoothHeavy=1 seeding does not trigger the "over the limit" notice at load.
 *   - onboarding: needs the help/tour provider to trigger for a fresh account; the fixture marks it complete.
 * Each skipped name is listed in the JSON printed by `shoot` (field "skipped").
 */
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { loadChromium as chromium, compare, SCREENSHOT_ARGS } from "./smooth-shots-driver.ts";

type Any = any;
const BASE = process.env.SMOOTH_BASE || "http://127.0.0.1:5290";
const SEND_SEL = ".msc-home-send:visible, .msc-chat-send:visible";
// Deterministic 320x240 gradient PNG (built with zlib, no extra dependency) for the image-lightbox trigger.
function gradientPng(width = 320, height = 240): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 255]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]); const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out;
  };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) { const i = y * (width * 3 + 1) + 1 + x * 3; raw[i] = (x * 255 / width) | 0; raw[i + 1] = (y * 255 / height) | 0; raw[i + 2] = 160; }
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = gradientPng();

async function fresh(page: Any, w: number, path = "/") {
  await page.goto(BASE + path, { waitUntil: "load" });
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: "暂不导入" }).click({ timeout: 500 }).catch(() => {});
  await page.waitForTimeout(200);
}
async function teacher(page: Any, w: number) {
  if (w < 1024) await page.locator("button", { hasText: "老师" }).first().click();
}
async function sendAndFinish(page: Any, w: number, text: string) {
  await teacher(page, w);
  await page.locator("textarea:visible").first().fill(text);
  await page.locator(SEND_SEL).first().click();
  await page.waitForFunction(() => { const fx = (window as Any).__fx; return fx.requests.length > 0 && fx.streaming === 0 && !document.querySelector(".msc-line-item-pending"); }, null, { timeout: 60_000 });
  await page.waitForTimeout(600);
}

type Overlay = { widths?: number[]; path?: string; open: (page: Any, w: number) => Promise<void>; ready: string };
const OVERLAYS: Record<string, Overlay> = {
  "nav-drawer": { ready: ".msc-nav-drawer",
    open: async (p) => { await p.getByRole("button", { name: "打开导航" }).click(); } },
  "composer-tools-sheet": { widths: [390], ready: ".msc-composer-tools-sheet",
    open: async (p, w) => { await teacher(p, w); await p.getByRole("button", { name: "更多选项" }).click(); } },
  "action-menu": { ready: ".msc-action-menu",
    open: async (p) => { await p.getByRole("button", { name: "新建", exact: true }).click(); } },
  "notebook-modal": { path: "/notebooks", ready: "[role=dialog]",
    open: async (p) => { await p.getByRole("button", { name: "+ 新书本" }).click(); } },
  "mates-limit": { ready: ".msc-mates-limit",
    open: async (p) => { await p.locator(".msc-mates-new-group").first().click(); } },
  "image-lightbox": { ready: ".msc-image-lightbox img",
    open: async (p, w) => {
      await teacher(p, w);
      await p.locator("input[type=file]").first().setInputFiles({ name: "a.png", mimeType: "image/png", buffer: PNG });
      await p.waitForTimeout(1000);
      await p.locator("button.msc-image-preview-viewer").first().evaluate((el: HTMLElement) => el.click());
    } },
};
const SKIPPED: Record<string, string> = {
  "reply-quote-sheet": "reply quoting is a build-time flag (selectedReplyEnabled(import.meta.env)); the shared fixture build leaves it off",
  "history-prune": "?smoothHeavy=1 seeding does not push the history count past the prune limit at load; no notice appears",
  "confirm-dialog": "Stop acts immediately for the fixture account (no paid-plan stop confirmation)",
  "review-source-dialog": "needs VITE_REVIEW_CARDS_ENABLED build flag + seeded sourced review card",
  "marked-sheet": "needs server annotation result on a student turn",
  "notebook-study-modal": "needs notebook entries and server study answers",
  "material-modal": "needs notebook materials",
  "room-drawer": "needs a multiplayer room (server)",
  "onboarding": "fixture marks help/onboarding complete",
};

async function openOne(browser: Any, name: string, w: number, h: number, theme: string, file: string): Promise<boolean> {
  const spec = OVERLAYS[name];
  const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, serviceWorkers: "block" });
  await context.addInitScript((t: string) => { try { localStorage.setItem("studywam-appearance", JSON.stringify({ theme: t, textSize: "medium", motion: "reduce" })); } catch {} }, theme);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  try {
    await fresh(page, w, spec.path || "/");
    await spec.open(page, w);
    await page.locator(spec.ready).first().waitFor({ state: "visible", timeout: 5000 });
    await page.waitForTimeout(900);
    await page.screenshot({ path: file, animations: "disabled" });
    return true;
  } catch (error) {
    console.error(`skip ${name} ${w}-${theme}: ${String(error).split("\n")[0]}`);
    return false;
  } finally { await context.close(); }
}

async function shoot(dir: string) {
  mkdirSync(dir, { recursive: true });
  const browser = await (await chromium()).launch({ args: SCREENSHOT_ARGS });
  const shots: Record<string, number> = {}; const failed: string[] = [];
  for (const [w, h] of [[390, 844], [1280, 860]]) for (const theme of ["day", "night"]) for (const [name, spec] of Object.entries(OVERLAYS)) {
    if (spec.widths && !spec.widths.includes(w)) continue;
    if (await openOne(browser, name, w, h, theme, join(dir, `${w}-${theme}-${name}.png`))) shots[name] = (shots[name] || 0) + 1;
    else failed.push(`${w}-${theme}-${name}`);
  }
  await browser.close();
  console.log(JSON.stringify({ dir, total: Object.values(shots).reduce((a, b) => a + b, 0), shots, failed, skipped: SKIPPED }, null, 1));
}

const [cmd, arg1, arg2] = process.argv.slice(2);
if (cmd === "shoot" && arg1) await shoot(arg1);
else if (cmd === "compare" && arg1 && arg2) await compare(arg1, arg2);
else if (cmd === "try" && arg1 && OVERLAYS[arg1]) {
  const browser = await (await chromium()).launch({ args: SCREENSHOT_ARGS });
  const w = Number(arg2 || 390); const out = join(tmpdir(), `overlay-try-${arg1}-${w}.png`);
  console.log(await openOne(browser, arg1, w, w < 1024 ? 844 : 860, "day", out), out);
  await browser.close();
} else { console.error("usage: overlay-shots-driver.ts shoot <dir> | compare <dirA> <dirB> | try <name> [width]"); process.exitCode = 2; }
