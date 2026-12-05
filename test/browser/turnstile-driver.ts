/** Turnstile on the auth screen (complete signed-out app, fake Turnstile, recorded Auth calls; no external requests).
 * Each protected call carries a fresh single-use token; without a token the request waits; the widget follows theme and action. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";
const { chromium } = await import(process.env.STUDYWAM_PLAYWRIGHT_PATH || "/opt/codex/cua_node/lib/node_modules/playwright-core/index.mjs");
const port = 5203, origin = `http://127.0.0.1:${port}`, output = "/tmp/studywam-turnstile";
await mkdir(output, { recursive: true });
const server = await createServer({
  envFile: false, cacheDir: "/tmp/studywam-turnstile-vite-cache",
  define: { "import.meta.env.VITE_TURNSTILE_SITE_KEY": JSON.stringify("1x00000000000000000000AA"), "import.meta.env.VITE_AUTH_DEMO_ENABLED": JSON.stringify("false"),
    "import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://synthetic-acceptance.supabase.invalid"), "import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY": JSON.stringify("sb_publishable_synthetic_acceptance_not_a_credential") },
  server: { host: "127.0.0.1", port, strictPort: true, hmr: false },
  plugins: [{ name: "turnstile-acceptance", enforce: "pre",
    transform(_code, id) { return id.split("?")[0].endsWith("/src/auth/supabase.ts") ? 'export { supabase, isSupabaseConfigured, authRedirectUrl } from "/test/browser/turnstile-auth.ts";' : null; } }],
});
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/chromium", headless: true, args: ["--no-sandbox"] });
// A stand-in for Cloudflare's script: issues "tok-N" shortly after render and after each reset, unless held.
const fakeTurnstile = (theme: string) => {
  let n = 0;
  const w = window as any;
  localStorage.setItem("studywam-locale", "zh");
  Date.prototype.getHours = () => theme === "night" ? 21 : 12;
  w.turnstileAudit = { calls: [], renders: [], resets: 0 };
  const issue = (opts: any) => setTimeout(() => { if (!w.turnstileHold) opts.callback(`tok-${++n}`); }, 30);
  const widgets = new Map<string, any>();
  w.turnstile = {
    render: (_el: HTMLElement, opts: any) => { const id = `w${widgets.size + 1}`; widgets.set(id, opts); w.turnstileAudit.renders.push({ action: opts.action, theme: opts.theme, appearance: opts.appearance, language: opts.language, sitekey: opts.sitekey }); issue(opts); return id; },
    reset: (id: string) => { w.turnstileAudit.resets++; issue(widgets.get(id)); },
    remove: (id: string) => { widgets.delete(id); },
    getResponse: () => undefined,
  };
};
try {
  for (const width of [1280, 390]) for (const theme of ["day", "night"] as const) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, serviceWorkers: "block" });
    await context.addInitScript(fakeTurnstile, theme);
    await context.route("**/*", async (route: any) => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    const page = await context.newPage(); page.setDefaultTimeout(30_000); const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(`${origin}/?theme=${theme}&locale=zh`); await page.locator("#auth-email").waitFor({ timeout: 90_000 });
    const audit = () => page.evaluate(() => (window as any).turnstileAudit);
    await page.waitForFunction(() => (window as any).turnstileAudit.renders.length > 0);
    assert.deepEqual((await audit()).renders[0], { action: "signin", theme: theme === "night" ? "dark" : "light", appearance: "interaction-only", language: "zh-CN", sitekey: "1x00000000000000000000AA" });

    // Sign-in carries the token; the request resets the widget, and the next attempt carries a new one.
    await page.locator("#auth-email").fill("learner@example.invalid"); await page.locator("#auth-password").fill("password-1");
    await page.waitForTimeout(100);
    await page.locator(".swam-submit").click(); await page.locator(".swam-error").waitFor();
    await page.waitForTimeout(100);
    await page.locator(".swam-submit").click();
    await page.waitForFunction(() => (window as any).turnstileAudit.calls.length === 2);
    let calls = (await audit()).calls;
    assert.deepEqual(calls.map((call: any) => call.args[0].options?.captchaToken), ["tok-1", "tok-2"], "Each sign-in uses a fresh token");
    assert.ok((await audit()).resets >= 2, "The widget is reset after every request");
    await page.screenshot({ path: `${output}/${width}-${theme}-signin.png` });

    // Without a token the request waits and says so.
    await page.evaluate(() => { (window as any).turnstileHold = true; });
    await page.locator(".swam-submit").click(); await page.waitForTimeout(100);
    await page.locator(".swam-submit").click();
    await page.locator(".swam-notice", { hasText: "正在进行安全验证" }).waitFor();
    assert.equal((await audit()).calls.length, 3, "Only the request that had a token was sent");
    await page.evaluate(() => { (window as any).turnstileHold = false; });

    // Forgot password → reset_password action.
    await page.locator(".swam-card__foot button").click();
    await page.waitForFunction(() => (window as any).turnstileAudit.renders.some((r: any) => r.action === "reset_password"));
    await page.waitForTimeout(100);
    await page.locator(".swam-submit").click();
    await page.waitForFunction(() => (window as any).turnstileAudit.calls.some((c: any) => c.op === "resetPasswordForEmail"));
    calls = (await audit()).calls;
    assert.ok(calls.find((c: any) => c.op === "resetPasswordForEmail").args[1].captchaToken, "The reset email carries a token");
    await page.locator(".swam-card__foot button").click();

    // Sign-up, then resending the code: signup and resend_otp actions, both with tokens; the code check has none.
    await page.locator('.swam-segmented [role="tab"]').nth(1).click();
    await page.waitForFunction(() => (window as any).turnstileAudit.renders.some((r: any) => r.action === "signup"));
    await page.locator("#auth-email").fill("new@example.invalid"); await page.locator("#auth-password").fill("password-1"); await page.locator("#auth-confirm-password").fill("password-1");
    await page.waitForTimeout(100);
    await page.locator(".swam-submit").click();
    await page.locator("#auth-signup-otp").waitFor();
    await page.waitForFunction(() => (window as any).turnstileAudit.renders.some((r: any) => r.action === "resend_otp"));
    await page.locator("#auth-signup-otp").fill("123456"); await page.locator(".swam-submit").click();
    await page.waitForFunction(() => (window as any).turnstileAudit.calls.some((c: any) => c.op === "verifyOtp"));
    calls = (await audit()).calls;
    assert.ok(calls.find((c: any) => c.op === "signUp").args[0].options.captchaToken, "Sign-up carries a token");
    assert.equal(JSON.stringify(calls.find((c: any) => c.op === "verifyOtp").args).includes("captcha"), false, "The code check needs no token");
    await page.screenshot({ path: `${output}/${width}-${theme}-otp.png` });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ width, theme, passed: true }));
    await context.close();
  }
} finally { await browser.close(); await server.close(); }
