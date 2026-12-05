/** Full-app visual audit: main pages at 1280 / 390, day / night, zh / en. Synthetic identity and backend only. */
import { mkdir, writeFile } from "node:fs/promises";
import { createTeammatesAppServer, TEAMMATES_ORIGIN } from "./teammates-app-server.ts";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "/opt/node-tools/node_modules/playwright-core/index.mjs");
const output = process.env.STUDYWAM_AUDIT_OUTPUT || "/tmp/studywam-frontend-audit";
await mkdir(output, { recursive: true });
const ALL_ROUTES = ["/", "/explain", "/review", "/notebooks", "/notebooks/qa-class-a", "/chat", "/teammates", "/account", "/settings", "/history", "/reports", "/memory", "/subscription", "/help"];
// Optional filters for quick iteration, e.g. STUDYWAM_AUDIT_ROUTES="/,/chat" STUDYWAM_AUDIT_MATRIX="1280-day-zh,390-night-en".
const ROUTES = process.env.STUDYWAM_AUDIT_ROUTES ? process.env.STUDYWAM_AUDIT_ROUTES.split(",") : ALL_ROUTES;
const MATRIX = process.env.STUDYWAM_AUDIT_MATRIX ? process.env.STUDYWAM_AUDIT_MATRIX.split(",") : undefined;
const fixture = await createTeammatesAppServer(); await fixture.server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ["--no-sandbox"] });
const results: Record<string, unknown>[] = [];
try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) {
    if (MATRIX && !MATRIX.includes(`${width}-${theme}-${locale}`)) continue;
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage(); const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: any) => { if (message.type() === "error") errors.push(message.text()); });
    for (const route of ROUTES) {
      errors.length = 0;
      await page.goto(`${TEAMMATES_ORIGIN}${route}?theme=${theme}&locale=${locale}&classroom=1`);
      await page.locator(".msc-app").waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      const metrics = await page.evaluate(() => {
        const defaultBlue = [...document.querySelectorAll("a, button")].filter(element => {
          const style = getComputedStyle(element); const box = element.getBoundingClientRect();
          return box.width > 0 && box.height > 0 && ["rgb(0, 0, 238)", "rgb(0, 0, 255)", "rgb(85, 26, 139)"].includes(style.color);
        }).map(element => (element.textContent || "").trim().slice(0, 40));
        const overflowing = [...document.querySelectorAll("body *")].filter(element => {
          const box = element.getBoundingClientRect(); return box.width > 0 && box.right > innerWidth + 1 && getComputedStyle(element).position !== "fixed";
        }).slice(0, 5).map(element => `${element.tagName.toLowerCase()}.${String(element.className).split(" ")[0]}`);
        return { scrollWidth: document.documentElement.scrollWidth, innerWidth, defaultBlue, overflowing, empty: !document.querySelector(".msc-app")?.textContent?.trim() };
      });
      const name = `${width}-${theme}-${locale}${route.replace(/\//g, "_") || "_"}`;
      await page.screenshot({ path: `${output}/${name}.png` });
      results.push({ name, route, width, theme, locale, ...metrics, errors: [...errors] });
      console.log(JSON.stringify(results.at(-1)));
    }
    await context.close();
  }
  await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
} finally { await browser.close(); await fixture.close(); }
