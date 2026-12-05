// Full application with synthetic API/auth only. Run with a local Playwright
// installation and CHROME_PATH (or Playwright's installed Chromium).
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";

const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "playwright");
const screenshots = process.env.STUDYWAM_SCREENSHOTS || "/tmp/studywam-account-fixes";
await mkdir(screenshots, { recursive: true });
const server = await createServer({
  server: { host: "127.0.0.1", port: 5197, strictPort: true },
  plugins: [{ name: "account-fixes-fixture", enforce: "pre",
    transformIndexHtml: { order: "pre", handler: (html) => html.replace(/src="\/src\/main\.tsx(?:\?[^"]*)?"/, 'src="/test/browser/a4-app-bootstrap.ts"') },
    transform(_code, id) {
      if (id.split("?")[0].endsWith("/src/auth/supabase.ts")) return 'export {supabase,isSupabaseConfigured,authRedirectUrl} from "/test/browser/account-fixes-auth.ts";';
      return null;
    },
  }],
});
let browser: any;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  for (const locale of ["zh", "en"]) for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    const context = await browser.newContext({ viewport: { width, height: 950 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: any) => { if (message.type() === "error") errors.push(message.text()); });
    const url = (path: string, params: string) => `http://127.0.0.1:5197${path}?ordinary=1&locale=${locale}&theme=${theme}&${params}`;
    await page.goto(url("/account", "gift=busy&giftBlocker=order&paystate=created"));
    await page.locator(".my-page .max-gift-actions .msc-btn-primary").click();
    await page.locator(".max-gift-dialog .msc-btn-primary:disabled").waitFor();
    assert.equal(await page.evaluate(() => (window as any).fixtureGift.claims), 0);
    assert.ok(await page.locator(".msc-desktop-sidebar,.msc-mobile-menu").count());
    await page.locator('.max-gift-dialog a[href^="/subscription?order="]').click();
    await page.locator(".payment-gate .payment-order-line").waitFor();
    assert.equal(new URL(page.url()).searchParams.get("order"), "qa-payment-order");
    const cancel = page.getByRole("button", { name: locale === "zh" ? /取消.*订单/ : /cancel.*order/i });
    await cancel.click();
    await page.locator(".payment-message-success").waitFor();
    assert.equal(await page.locator(".payment-presubmit").count(), 0);
    await page.locator('a[href="/account#max-gift"]').click();
    await page.locator(".max-gift-section .msc-btn-primary:not(:disabled)").first().waitFor();

    await page.goto(url("/account", "gift=busy&giftBlocker=study"));
    await page.locator(".max-gift-blockers").waitFor();
    await page.locator(".max-gift-blockers").scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: `${screenshots}/gift-${locale}-${width}-${theme}.png` });
    await page.locator('.max-gift-section a[href="/settings?help=max-gift#feedback"]').click();
    await page.waitForFunction(() => document.activeElement?.id === "feedback-message" && (document.querySelector("#feedback-message") as HTMLTextAreaElement)?.value.includes("Max"));
    assert.ok((await page.locator("#feedback-message").inputValue()).includes("Max"));
    assert.equal(await page.locator(".community-success").count(), 0);

    await page.goto(url("/", "signedout=1"));
    await page.getByRole("tab", { name: locale === "zh" ? "注册" : "Sign up", exact: true }).click();
    await page.locator('input[type="email"]').fill("fixture@example.invalid");
    const passwords = page.locator('input[type="password"]');
    await passwords.nth(0).fill("FixturePassword1!");
    await passwords.nth(1).fill("DifferentPassword1!");
    await page.locator('button[type="submit"]').click();
    await page.getByRole("alert").waitFor();
    assert.match(await page.getByRole("alert").innerText(), locale === "zh" ? /不一致/ : /don't match/);
    assert.equal(await page.evaluate(() => (window as any).fixtureAuth.signups), 0);
    await passwords.nth(1).fill("FixturePassword1!");
    await page.evaluate(() => { (window as any).fixtureAuth.error = { code: "email_address_not_authorized", status: 400, message: "private upstream details" }; });
    await page.locator('button[type="submit"]').click();
    await page.locator(".auth-problem-details").waitFor();
    await page.locator(".auth-problem-details summary").click();
    assert.doesNotMatch(await page.getByRole("alert").innerText(), /private upstream/);
    assert.match(await page.locator(".auth-problem-details code").innerText(), /email_address_not_authorized/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({ path: `${screenshots}/auth-${locale}-${width}-${theme}.png` });
    await page.evaluate(() => { (window as any).fixtureAuth.error = { code: "over_email_send_rate_limit", status: 429 }; });
    await page.locator('button[type="submit"]').click();
    await page.getByRole("button", { name: locale === "zh" ? "我已收到验证码" : "I already have a code" }).click();
    await page.locator('input[autocomplete="one-time-code"]').waitFor();
    assert.equal(await page.evaluate(() => (window as any).fixtureAuth.resends), 0);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(JSON.stringify({ locale, width, theme, passed: true }));
  }
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0];
  if (page) { console.error(await page.locator("body").innerText()); await page.screenshot({ path: `${screenshots}/failure.png` }); }
  throw error;
} finally { await browser?.close(); await server.close(); }
