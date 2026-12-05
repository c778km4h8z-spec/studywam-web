/**
 * Smoothness screenshot set + pixel compare (docs/SMOOTHNESS_PLAN.md S0). Synthetic account, local fixture only.
 *
 *   node --experimental-strip-types test/browser/smooth-shots-driver.ts shoot [dir]      # 12 routes + teacher conversation (empty / waiting / reply)
 *                                                                                         # x 390 / 1280 x day / night = 60 PNGs; needs the dev server
 *                                                                                         # (smooth-app-server.ts dev) at SMOOTH_BASE (default http://127.0.0.1:5290)
 *   node --experimental-strip-types test/browser/smooth-shots-driver.ts compare <dirA> <dirB>
 *                                                                                         # per image: identical or differing bounding box; JSON on stdout
 *
 * Output dir: argument, else SMOOTH_SHOTS_DIR, else <tmpdir>/studywam-smooth-shots. Playwright: STUDYWAM_PLAYWRIGHT_PATH, else `playwright`, else /opt/node-tools.
 * Waiting frames hold synthetic text; software rendering and disabled screenshot animations reduce compositing noise.
 */
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Any = any;
export async function loadChromium(): Promise<Any> {
  const explicit = process.env.STUDYWAM_PLAYWRIGHT_PATH;
  if (explicit) return (await import(explicit)).chromium;
  try { return createRequire(import.meta.url)("playwright").chromium; }
  catch { const fallback: string = "/opt/node-tools/node_modules/playwright-core/index.mjs"; return (await import(fallback)).chromium; }
}

const BASE = process.env.SMOOTH_BASE || "http://127.0.0.1:5290";
const ROUTES = ["/", "/explain", "/review", "/notebooks", "/wrong-book", "/cards", "/history", "/report", "/mine", "/chat", "/subscription", "/memory"];
const SEND_SEL = ".msc-home-send:visible, .msc-chat-send:visible";
export const SCREENSHOT_ARGS = [
  "--disable-gpu", "--force-color-profile=srgb", "--disable-threaded-animation",
  "--disable-threaded-scrolling", "--run-all-compositor-stages-before-draw",
  "--disable-new-content-rendering-timeout", "--disable-partial-raster", "--disable-skia-runtime-opts",
];

async function shoot(dir: string) {
  mkdirSync(dir, { recursive: true });
  // Use software rendering to reduce SVG pencil-filter compositing noise.
  const browser = await (await loadChromium()).launch({ args: SCREENSHOT_ARGS });
  let count = 0;
  for (const [w, h] of [[390, 844], [1280, 860]]) for (const theme of ["day", "night"]) {
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, serviceWorkers: "block" });
    await context.addInitScript((t: string) => { try { localStorage.setItem("studywam-appearance", JSON.stringify({ theme: t, textSize: "medium", motion: "reduce" })); } catch {} }, theme);
    const page = await context.newPage();
    const snap = async (name: string) => { await page.screenshot({ path: join(dir, `${w}-${theme}-${name}.png`), animations: "disabled" }); count++; };
    for (const r of ROUTES) {
      await page.goto(BASE + r, { waitUntil: "load" }).catch(() => {});
      await page.waitForTimeout(r === "/" ? 2500 : 1200);
      await page.getByRole("button", { name: "暂不导入" }).click({ timeout: 500 }).catch(() => {});
      await page.waitForTimeout(200);
      await snap(r === "/" ? "home" : r.slice(1));
    }
    // Teacher conversation: empty composer with text, waiting for the reply, finished reply.
    await page.goto(BASE + "/", { waitUntil: "load" }); await page.waitForTimeout(1500);
    await page.getByRole("button", { name: "暂不导入" }).click({ timeout: 500 }).catch(() => {});
    if (w < 1024) await page.locator("button", { hasText: "老师" }).first().click().catch(() => {});
    await page.locator("textarea:visible").first().fill("求二次函数 f(x)=ax²+bx+c 的最小值").catch(() => {});
    await snap("teacher-empty");
    // Hold synthetic reply text until the waiting frame is captured. A wall-clock
    // streaming frame otherwise differs between identical builds on a busy host.
    const chunkChars = await page.evaluate(() => {
      const fx = (window as Any).__fx;
      const previous = fx.chunkChars;
      fx.chunkChars = 0;
      return previous;
    });
    await page.locator(SEND_SEL).first().click().catch(() => {});
    await page.waitForTimeout(700);
    await snap("teacher-waiting");
    await page.evaluate((previous: number) => { (window as Any).__fx.chunkChars = previous; }, chunkChars);
    await page.waitForFunction(() => { const fx = (window as Any).__fx; return fx.requests.length > 0 && fx.streaming === 0 && !document.querySelector(".msc-line-item-pending"); }, null, { timeout: 60_000 }).catch(() => {});
    await page.waitForTimeout(600);
    await snap("teacher-reply");
    await context.close();
  }
  await browser.close();
  console.log(JSON.stringify({ dir, shots: count }));
}

/** Pixel compare in a blank page: decode both PNGs onto canvases and diff RGBA. No extra dependencies. */
export async function compare(a: string, b: string) {
  const namesA = readdirSync(a).filter((f) => f.endsWith(".png")).sort();
  const setB = new Set(readdirSync(b).filter((f) => f.endsWith(".png")));
  const browser = await (await loadChromium()).launch({ args: SCREENSHOT_ARGS });
  const page = await browser.newPage();
  const diffs: Any[] = []; const missing: string[] = []; let same = 0;
  for (const name of namesA) {
    if (!setB.has(name)) { missing.push(name); continue; }
    const res = await page.evaluate(async ([x, y]: string[]) => {
      const load = async (b64: string) => { const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode(); const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d")!; g.drawImage(img, 0, 0); return { w: img.width, h: img.height, d: g.getImageData(0, 0, img.width, img.height).data }; };
      const p = await load(x), q = await load(y);
      if (p.w !== q.w || p.h !== q.h) return { sizeMismatch: [p.w, p.h, q.w, q.h] };
      let minX = p.w, minY = p.h, maxX = -1, maxY = -1, n = 0;
      for (let i = 0; i < p.d.length; i += 4) {
        if (p.d[i] !== q.d[i] || p.d[i + 1] !== q.d[i + 1] || p.d[i + 2] !== q.d[i + 2] || p.d[i + 3] !== q.d[i + 3]) {
          const px = (i / 4) % p.w, py = Math.floor(i / 4 / p.w); n++;
          if (px < minX) minX = px; if (px > maxX) maxX = px; if (py < minY) minY = py; if (py > maxY) maxY = py;
        }
      }
      return n === 0 ? { same: true } : { pixels: n, box: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } };
    }, [readFileSync(join(a, name)).toString("base64"), readFileSync(join(b, name)).toString("base64")]);
    if (res.same) same++; else diffs.push({ name, ...res });
  }
  await browser.close();
  const onlyB = [...setB].filter((n) => !namesA.includes(n));
  console.log(JSON.stringify({ identical: same, different: diffs.length, diffs, onlyInA: missing, onlyInB: onlyB }, null, 1));
}

if (import.meta.main) {
  const [cmd, arg1, arg2] = process.argv.slice(2);
  if (cmd === "shoot") await shoot(arg1 || process.env.SMOOTH_SHOTS_DIR || join(tmpdir(), "studywam-smooth-shots"));
  else if (cmd === "compare" && arg1 && arg2) await compare(arg1, arg2);
  else { console.error("usage: smooth-shots-driver.ts shoot [dir] | compare <dirA> <dirB>"); process.exitCode = 2; }
}
