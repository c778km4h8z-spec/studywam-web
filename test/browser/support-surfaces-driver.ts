import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs real W12 support components; callbacks are synthetic and no provider/payment request is made.
const profile = await mkdtemp(join(tmpdir(), "studywam-w12-chrome-"));
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let ws: WebSocket | undefined;
try {
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chrome startup timeout")), 15_000);
    let stderr = "";
    chrome.stderr.on("data", (data) => {
      stderr += String(data);
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once("error", reject);
    chrome.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}`)); });
  });
  ws = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    ws!.addEventListener("open", () => resolve(), { once: true });
    ws!.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const pending = new Map<number, { method: string; resolve: (result: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const exceptions: string[] = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") exceptions.push(JSON.stringify(message.params.exceptionDetails));
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer); pending.delete(message.id);
    if (message.error) handler.reject(new Error(`${handler.method}: ${JSON.stringify(message.error)}`));
    else handler.resolve(message.result);
  });
  function send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    const callId = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(callId); reject(new Error(`CDP timeout: ${method}`)); }, 10_000);
      pending.set(callId, { method, resolve, reject, timer });
      ws!.send(JSON.stringify({ id: callId, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId);
  await cdp("Page.enable"); await cdp("Runtime.enable");
  async function evaluate(expression: string): Promise<any> {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  const waitFor = async (expression: string) => {
    const end = Date.now() + 10_000;
    while (Date.now() < end) {
      if (await evaluate(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw new Error(`DOM timeout: ${expression}`);
  };
  async function click(selector: string) {
    const rect = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('Missing visible control: ' + ${JSON.stringify(selector)});
      el.scrollIntoView({block:'center'});
      const r = el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...rect, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...rect, button: "left", clickCount: 1 });
  }
  async function assertNoOverflow(stage: string) {
    const metrics = await evaluate("({width:innerWidth, scrollWidth:document.documentElement.scrollWidth})");
    assert.ok(metrics.scrollWidth <= metrics.width + 1, JSON.stringify({ stage, ...metrics }));
    return { stage, ...metrics };
  }
  const results = [];
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/support-surfaces.html?theme=${theme}&case=${width}-${theme}` });
    await waitFor("!!document.querySelector('#support-ready')");
    await waitFor("!!document.querySelector('.my-page')");
    assert.ok(await evaluate("document.body.innerText.includes('导入导出备份')"));
    assert.ok(await evaluate("document.body.innerText.includes('意见反馈')"));
    const myLayout = await assertNoOverflow("my");
    await click("button[data-view='backup']");
    await waitFor("!!document.querySelector('.msc-backup-page')");
    assert.ok(await evaluate("document.body.innerText.includes('选择备份文件')"));
    const backupLayout = await assertNoOverflow("backup-before-export");
    await click(".msc-backup-actions section:first-child button");
    await waitFor("document.body.innerText.includes('已生成备份文件')");
    const backupExportLayout = await assertNoOverflow("backup-after-export");
    await click("button[data-view='subscription']");
    await waitFor("!!document.querySelector('.subscription-page')");
    assert.ok(await evaluate("document.body.innerText.includes('选择适合你的 StudyWAM')"));
    const subscriptionLayout = await assertNoOverflow("subscription-before-select");
    if (width === 390) {
      await click(".subscription-plan-tabs button:nth-child(2)");
      assert.equal(await evaluate("document.querySelector('.subscription-plan-tabs button[aria-selected=true]')?.textContent?.trim()"), "Plus");
    } else {
      await click(".subscription-card-wrap:nth-child(2) .subscription-card");
      assert.equal(await evaluate("document.querySelector('.subscription-card-wrap:nth-child(2) .subscription-card[aria-pressed=true]') !== null"), true);
    }
    const subscriptionSelectedLayout = await assertNoOverflow("subscription-after-select");
    await click("button[data-view='auth']");
    await waitFor("!!document.querySelector('.swam-cover')");
    assert.ok(await evaluate("document.body.innerText.includes('登录 StudyWAM') || document.body.innerText.includes('账号服务暂时不可用')"));
    const authLayout = await assertNoOverflow("auth");
    results.push({ width, theme, layouts: [myLayout, backupLayout, backupExportLayout, subscriptionLayout, subscriptionSelectedLayout, authLayout], actions: "my / backup export / subscription selection / auth passed" });
  }
  assert.deepEqual(exceptions, [], "Browser exceptions");
  console.log(JSON.stringify({ results }, null, 2));
} finally {
  ws?.close();
  if (chrome.exitCode === null) {
    const exit = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill("SIGTERM");
    await exit;
  }
  await rm(profile, { recursive: true, force: true });
}
