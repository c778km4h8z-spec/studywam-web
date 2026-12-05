// Re-run existing feature acceptance against one combined source tree. All
// evidence goes into a fresh directory; original PR evidence stays untouched.
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const appRoot = process.cwd();
const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
const evidenceRoot = resolve(process.env.COMBINED_REGRESSION_OUTPUT || `docs/verification/combined/regressions/${stamp}`);
const playwrightPath = process.env.STUDYWAM_PLAYWRIGHT_PATH || "/opt/codex/runtimes/cua/lib/node_modules/playwright-core/index.mjs";
const mainRoot = process.env.COMBINED_MAIN_ROOT || "/tmp/studywam-combined-main";
const requested = process.env.COMBINED_REGRESSION_CASES?.split(",").map(value => value.trim()).filter(Boolean);
const selected = (name: string) => !requested || requested.includes(name);
const commonEnv = { ...process.env, STUDYWAM_PLAYWRIGHT_PATH: playwrightPath, CHROME_PATH: "/usr/bin/chromium", CHROME_BIN: "/usr/bin/chromium",
  VITE_SUPABASE_URL: "https://synthetic-acceptance.supabase.invalid", VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic_acceptance_not_a_credential" };
const results: Record<string, unknown>[] = [];
const prepared: Record<string, unknown>[] = [];
let finished = false;
await mkdir(evidenceRoot, { recursive: true });

async function productHash(root: string, compat = true): Promise<string> {
  const paths: string[] = [];
  async function walk(directory: string) {
    for (const item of await readdir(join(root, directory), { withFileTypes: true })) {
      const path = `${directory}/${item.name}`;
      if (item.isDirectory()) await walk(path);
      else if (/\.(ts|tsx|js|jsx|css)$/.test(path)) paths.push(path);
    }
  }
  for (const directory of ["src", "shared", "cloudflare/api", ...(compat ? ["cloudflare/compat"] : [])]) await walk(directory);
  paths.push("vite.config.js", "package.json", "package-lock.json");
  const hash = createHash("sha256");
  for (const path of paths.sort()) { hash.update(path + "\0"); hash.update(await readFile(join(root, path))); }
  return hash.digest("hex");
}

const sourceBefore = await productHash(appRoot);
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
await save();

async function command(name: string, file: string, env: Record<string, string> = {}): Promise<number> {
  const started = new Date().toISOString();
  const before = await productHash(appRoot);
  const logfile = join(evidenceRoot, `${name}.log`);
  const log = createWriteStream(logfile);
  const args = ["--experimental-strip-types", file];
  const child = spawn(process.execPath, args, { cwd: appRoot, env: { ...commonEnv, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.pipe(log, { end: false }); child.stderr?.pipe(log, { end: false });
  const code = await new Promise<number>(resolveCode => { child.once("error", error => { log.write(String(error)); resolveCode(127); }); child.once("close", value => resolveCode(value ?? 128)); });
  await new Promise<void>(done => log.end(done));
  const after = await productHash(appRoot);
  results.push({ name, command: [process.execPath, ...args], env, started, completed: new Date().toISOString(), exitCode: code, sourceBefore: before, sourceAfter: after, sourceStable: before === after, logfile });
  await save();
  console.log(JSON.stringify({ name, exitCode: code, sourceStable: before === after, logfile }));
  return code;
}

async function save() {
  const sourceAfter = await productHash(appRoot);
  await writeFile(join(evidenceRoot, "runner-results.json"), JSON.stringify({ started: stamp, revision, sourceBefore, sourceAfter, sourceStable: sourceBefore === sourceAfter,
    hashScope: "Sorted src/shared/cloudflare/api/cloudflare/compat TS/JS/CSS paths + NUL + bytes; vite.config.js/package.json/package-lock.json",
    scope: "Existing feature drivers rerun against combined source. Synthetic identity/API/Queue/storage/model fixtures; loopback only. Cross-feature acceptance is recorded separately.",
    requested: requested || "all", complete: finished, passed: finished && results.length > 0 && results.every(result => result.exitCode === 0 && result.sourceStable === true) && sourceBefore === sourceAfter, prepared, results }, null, 2) + "\n");
}

async function startServer(name: string, file: string, port: number, env: Record<string, string> = {}): Promise<ChildProcess> {
  if (["test/browser/demo-app-server.ts", "test/browser/f10-app-server.ts"].includes(file)) {
    const original = await readFile(file, "utf8");
    assert.ok(original.includes('from "vite"'));
    let isolated = original.replace('from "vite"', `from ${JSON.stringify(join(appRoot, "node_modules/vite/dist/node/index.js"))}`)
      .replace("server: { host:", "server: { hmr: false, ws: false, host:");
    if (file === "test/browser/f10-app-server.ts") {
      // Repeated fixture seeding is account erasure, not an application history
      // restore. Ordinary product deletion keeps the #13 anti-revival fences.
      isolated = isolated.replace("transform(_code, id) {", `transform(_code, id) {
      if (id.split("?")[0].endsWith("/test/browser/f10-app-bootstrap.ts")) return _code
        .replace("clearHistorySessions, saveHistorySession, saveWrongBookImage", "clearHistorySessions, clearHistoryWriteFences, saveHistorySession, saveWrongBookImage")
        .replace("await clearHistorySessions(owner);", "await clearHistorySessions(owner); await clearHistoryWriteFences(owner);");`);
    }
    const temporary = await mkdtemp(join(tmpdir(), `studywam-combined-${name}-server-`));
    const target = join(temporary, "server.ts"); await writeFile(target, isolated);
    await writeFile(join(evidenceRoot, `${name}-executed-server.ts`), isolated);
    prepared.push({ name: `${name}-server`, adaptation: "Disable development HMR; F10 synthetic account reseeding also erases only that fixture account's write fences. Product code and feature assertions unchanged.", originalSha256: createHash("sha256").update(original).digest("hex"), executedSha256: createHash("sha256").update(isolated).digest("hex") });
    file = target;
  }
  const log = createWriteStream(join(evidenceRoot, `${name}-server.log`));
  const child = spawn(process.execPath, ["--experimental-strip-types", file], { cwd: appRoot, env: { ...commonEnv, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.pipe(log, { end: false }); child.stderr?.pipe(log, { end: false });
  child.once("close", () => log.end());
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`${name} server exited ${child.exitCode}`);
    try { const response = await fetch(`http://127.0.0.1:${port}/`); if (response.ok) return child; } catch { /* Start-up only. */ }
    await new Promise(done => setTimeout(done, 100));
  }
  child.kill("SIGTERM"); throw new Error(`${name} server did not become ready`);
}

async function stopServer(child: ChildProcess) {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>(done => { const timer = setTimeout(() => { child.kill("SIGKILL"); done(); }, 5_000); child.once("close", () => { clearTimeout(timer); done(); }); });
}

async function warmServer(name: string, url: string, selector: string) {
  // Compile lazy application modules before starting the unchanged 10/15s
  // acceptance clocks. Warm-up is separate evidence and never a feature pass.
  const { chromium } = await import(playwrightPath);
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const page = await browser.newPage();
  const errors: string[] = [], external: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  await page.route("**/*", (route: any) => {
    const request = new URL(route.request().url());
    if (["http:", "https:"].includes(request.protocol) && request.origin !== new URL(url).origin) { external.push(request.href); return route.abort(); }
    return route.continue();
  });
  try {
    await page.goto(url); await page.locator(selector).waitFor({ timeout: 60_000 });
    await writeFile(join(evidenceRoot, `${name}-compilation-warmup.json`), JSON.stringify({ scope: "Compiler warm-up only; no acceptance claim", url, selector, errors, external, sourceHash: await productHash(appRoot) }, null, 2) + "\n");
    assert.deepEqual(external, []);
  } finally { await browser.close(); }
}

async function standalone(name: string, file: string) {
  const output = join(evidenceRoot, name); await mkdir(output, { recursive: true });
  await command(name, file, { STUDYWAM_SCREENSHOTS: output, STUDYWAM_SELECTED_REPLY_OUTPUT: output });
}

async function demo(disabled: boolean) {
  const name = disabled ? "demo-disabled" : "demo";
  const output = join(evidenceRoot, name); await mkdir(output, { recursive: true });
  const env = { DEMO_PORT: "5199", DEMO_DISABLED: String(disabled), DEMO_SCREENSHOT_DIR: output };
  const server = await startServer(name, "test/browser/demo-app-server.ts", 5199, env);
  try { await command(name, "test/browser/demo-driver.ts", env); } finally { await stopServer(server); }
}

async function f10() {
  const output = join(evidenceRoot, "f10"); await mkdir(output, { recursive: true });
  const temporary = await mkdtemp(join(tmpdir(), "studywam-combined-f10-"));
  const original = await readFile("test/browser/f10-driver.ts", "utf8");
  assert.ok(original.includes('const output = "docs/verification/t2";'));
  const transformed = original.replace('const output = "docs/verification/t2";', `const output = ${JSON.stringify(output)};`);
  const driver = join(temporary, "f10-driver.ts"); await writeFile(driver, transformed);
  await writeFile(join(output, "executed-driver.ts"), transformed);
  prepared.push({ name: "f10", adaptation: "Output directory only; feature assertions preserved", originalSha256: createHash("sha256").update(original).digest("hex"), executedSha256: createHash("sha256").update(transformed).digest("hex") });
  const enabled = await startServer("f10-enabled", "test/browser/f10-app-server.ts", 5198);
  let disabled: ChildProcess | undefined;
  try {
    disabled = await startServer("f10-disabled", "test/browser/f10-app-server.ts", 5199, { F10_REVIEW_ENABLED: "false" });
    await warmServer("f10-enabled", "http://127.0.0.1:5198/review?scenario=cards&locale=en&theme=day&seed=warmup", ".msc-review-start button");
    await warmServer("f10-disabled", "http://127.0.0.1:5199/review?scenario=cards&locale=en&theme=day&seed=warmup", ".msc-review-start button");
    await command("f10", driver);
    await command("f10-extras", driver, { F10_EXTRAS_ONLY: "true" });
  } finally { await stopServer(enabled); if (disabled) await stopServer(disabled); }
}

async function t4() {
  const output = join(evidenceRoot, "t4"); await mkdir(output, { recursive: true });
  const temporary = await mkdtemp(join(tmpdir(), "studywam-combined-t4-"));
  const original = await readFile("test/browser/t4-widgets-driver.ts", "utf8");
  assert.ok(original.includes("const output = 'docs/verification/t4';"));
  const throttleBeforeNavigation = "await cdp('Emulation.setCPUThrottlingRate', { rate: 4 });\n  reducedMotion = true; cpuRate = 4;\n  await navigate('theme=day&locale=en');";
  assert.ok(original.includes(throttleBeforeNavigation));
  const transformed = original.replace("const output = 'docs/verification/t4';", `const output = ${JSON.stringify(output)};`)
    .replace("'../../cloudflare/api/mcp/widgets.generated.ts'", JSON.stringify(join(appRoot, "cloudflare/api/mcp/widgets.generated.ts")))
    .replace(throttleBeforeNavigation, "reducedMotion = true; cpuRate = 1;\n  await navigate('theme=day&locale=en');\n  await cdp('Emulation.setCPUThrottlingRate', { rate: 4 });\n  cpuRate = 4;\n  await send('Emulation.setCPUThrottlingRate', { rate: 4 }, widgetSession);");
  const driver = join(temporary, "t4-widgets-driver.ts"); await writeFile(driver, transformed);
  await writeFile(join(output, "executed-driver.ts"), transformed);
  prepared.push({ name: "t4", adaptation: "Redirect output and digest import; warm host before applying CPU4 to parent and opaque iframe, then run unchanged widget action/motion/200%/keyboard assertions", originalSha256: createHash("sha256").update(original).digest("hex"), executedSha256: createHash("sha256").update(transformed).digest("hex") });
  const server = await startServer("t4", "test/browser/t4-widgets-app-server.ts", 5197);
  try {
    await warmServer("t4", "http://127.0.0.1:5197/?locale=en&theme=day", ".msc-home-composer textarea");
    await command("t4", driver);
  } finally { await stopServer(server); }
}

async function prepareT6(root: string, output: string, snapshot: string) {
  const temporary = await mkdtemp(join(tmpdir(), `studywam-combined-t6-${snapshot}-`));
  const fixtureSource = join(appRoot, "docs/verification/t6/batch7");
  const currentT6Hash = await productHash(root, false);
  await cp(join(fixtureSource, "fixtures"), temporary, { recursive: true });
  const drivers = await readdir(join(fixtureSource, "drivers"));
  for (const filename of drivers) {
    // Main predates T6 modules. Its original baseline bootstrap avoids eager
    // resolution of candidate-only modules even while the feature is off.
    const originalPath = snapshot === "main" && filename === "bootstrap.ts"
      ? join(appRoot, "docs/verification/t6/drivers/bootstrap.ts") : join(fixtureSource, "drivers", filename);
    const original = await readFile(originalPath, "utf8");
    let content = original.replaceAll("/tmp/t6-browser/node_modules/playwright/index.mjs", playwrightPath).replaceAll("/tmp/t6-browser", temporary)
      .replaceAll("8ff075e8abaa8bf2f617bd9c139b47151d99102ade095f156609155af35ac259", currentT6Hash);
    if (filename === "batch7-helpers.ts") {
      content = content.replace("appRoot = '/workspace/math-study-companion-6'", `appRoot = ${JSON.stringify(root)}`)
        .replace("root = `${appRoot}/docs/verification/t6/batch7`", `root = ${JSON.stringify(join(output, "batch7"))}`);
    }
    if (["driver.ts", "compare-disabled.ts"].includes(filename)) content = content.replace('const root = "/workspace/math-study-companion-6/docs/verification/t6";', `const root = ${JSON.stringify(output)};`);
    if (filename === "batch7-integrity.ts") content = content.replaceAll("${appRoot}/docs/verification/t6", output);
    await writeFile(join(temporary, filename), content);
    await mkdir(join(output, `${snapshot}-drivers`), { recursive: true });
    await writeFile(join(output, `${snapshot}-drivers`, filename), content);
    prepared.push({ name: `t6-${snapshot}/${filename}`, originalSha256: createHash("sha256").update(original).digest("hex"), executedSha256: createHash("sha256").update(content).digest("hex") });
  }
  return { temporary, currentT6Hash };
}

async function t6() {
  const output = join(evidenceRoot, "t6"); await mkdir(output, { recursive: true });
  const baseline = await prepareT6(mainRoot, output, "main");
  const baselineServer = await startServer("t6-main", join(baseline.temporary, "server.ts"), 5196, { T6_APP_ROOT: mainRoot });
  try { await command("t6-main-baseline", join(baseline.temporary, "driver.ts"), { T6_PHASE: "baseline" }); } finally { await stopServer(baselineServer); }
  const candidate = await prepareT6(appRoot, output, "candidate");
  const candidateServer = await startServer("t6-candidate", join(candidate.temporary, "server.ts"), 5196);
  try {
    for (const script of ["batch7-driver", "batch7-edges", "batch7-zero"]) await command(`t6-${script}`, join(candidate.temporary, `${script}.ts`));
    await command("t6-default-off", join(candidate.temporary, "driver.ts"), { T6_PHASE: "batch7-disabled" });
    await command("t6-default-off-compare", join(candidate.temporary, "compare-disabled.ts"), { T6_DISABLED_PHASE: "batch7-disabled" });
    await command("t6-integrity", join(candidate.temporary, "batch7-integrity.ts"));
  } finally { await stopServer(candidateServer); }
}

try {
  if (selected("demo")) await demo(false);
  if (selected("demo-disabled")) await demo(true);
  if (selected("help")) await standalone("help", "test/browser/help-driver.ts");
  if (selected("f10")) await f10();
  if (selected("t4")) await t4();
  if (selected("cloud-sync")) await standalone("cloud-sync", "test/browser/cloud-sync-fix-driver.ts");
  if (selected("background")) await standalone("background", "test/browser/background-recovery-driver.ts");
  if (selected("search")) await standalone("search", "scripts/verification/t5-web-search.ts");
  if (selected("selected-reply")) await standalone("selected-reply", "test/browser/selected-reply-driver.ts");
  if (selected("t6")) await t6();
} catch (error) {
  results.push({ name: "runner-error", exitCode: 1, error: String(error), sourceStable: (await productHash(appRoot)) === sourceBefore });
  console.error(error);
} finally { finished = true; await save(); }
if (results.some(result => result.exitCode !== 0 || result.sourceStable !== true) || (await productHash(appRoot)) !== sourceBefore) process.exitCode = 1;
