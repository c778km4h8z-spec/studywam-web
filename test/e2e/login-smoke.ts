/** Web login smoke test: open the site, sign in with a dedicated test account, assert the signed-in app renders and survives a reload.
 * Credentials come only from STUDYWAM_SMOKE_EMAIL / STUDYWAM_SMOKE_PASSWORD; without them the test skips (exit 0).
 * Run: npm run smoke:login. Checklist and the Turnstile limitation: docs/RELEASE_CHECKLIST.md. */
import process from "node:process";

const email = process.env.STUDYWAM_SMOKE_EMAIL, password = process.env.STUDYWAM_SMOKE_PASSWORD;
const url = process.env.STUDYWAM_SMOKE_URL || "https://studywam.com";
if (!email || !password) {
  console.log("login smoke: skipped (set STUDYWAM_SMOKE_EMAIL and STUDYWAM_SMOKE_PASSWORD to run)");
  process.exit(0);
}
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true });
const signedIn = ".msc-desktop-sidebar";
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.locator("#auth-email").waitFor({ timeout: 60_000 });
  await page.locator("#auth-email").fill(email);
  await page.locator("#auth-password").fill(password);
  await page.locator(".swam-submit").click();
  const outcome = await Promise.race([
    page.locator(signedIn).waitFor({ timeout: 45_000 }).then(() => "ok"),
    page.locator(".swam-error").waitFor({ timeout: 45_000 }).then(async () => `auth error: ${await page.locator(".swam-error").innerText()}`),
  ]).catch(() => "timeout waiting for the signed-in app (Turnstile may not have cleared for an automated browser; see docs/RELEASE_CHECKLIST.md)");
  if (outcome !== "ok") throw new Error(`login smoke failed at ${url}: ${outcome}`);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(signedIn).waitFor({ timeout: 45_000 });
  console.log(`login smoke: ok (${url}, signed in and still signed in after reload)`);
} finally {
  await browser.close();
}
