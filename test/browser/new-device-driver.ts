import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the real NewDeviceImportPrompt and its account-scoped storage behavior.
const profile = await mkdtemp(join(tmpdir(), "studywam-w13-chrome-"));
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
  const results = [];
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    const currentAccount = `browser-new-device-${width}-${theme}`;
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/new-device.html?theme=${theme}&mode=missing&account=${encodeURIComponent(currentAccount)}` });
    await waitFor("!!document.querySelector('#harness-ready')");
    await waitFor("!!document.querySelector('.msc-new-device-prompt')");
    assert.equal(await evaluate("document.querySelector('.msc-new-device-prompt h2')?.textContent"), "要把之前设备上的学习记录导过来吗？");
    assert.equal(await evaluate("document.querySelector('.msc-new-device-prompt')?.getAttribute('role')"), null);
    const promptMetrics = await evaluate("(() => { const prompt = document.querySelector('.msc-new-device-prompt'); const rect = prompt?.getBoundingClientRect(); return { width: innerWidth, scrollWidth: document.documentElement.scrollWidth, promptWidth: rect?.width || 0, promptRight: rect?.right || 0 }; })()");
    assert.ok(promptMetrics.scrollWidth <= width + 1, JSON.stringify({ stage: "prompt", ...promptMetrics }));
    assert.ok(promptMetrics.promptRight <= width + 1, JSON.stringify({ stage: "prompt", ...promptMetrics }));
    const key = `studywam-new-device-import-seen:${encodeURIComponent(currentAccount)}`;
    await click(".msc-new-device-actions button:last-child");
    await waitFor("!document.querySelector('.msc-new-device-prompt')");
    assert.equal(await evaluate(`localStorage.getItem(${JSON.stringify(key)})`), "1");
    assert.equal(await evaluate(`localStorage.getItem(${JSON.stringify(`studywam-new-device-import-state:${encodeURIComponent(currentAccount)}`)})`), "dismissed");
    await click("[data-action='switch-account']");
    await waitFor("!!document.querySelector('.msc-new-device-prompt')");
    await click(".msc-new-device-actions button:first-child");
    await waitFor("!document.querySelector('.msc-new-device-prompt')");
    assert.equal(await evaluate(`localStorage.getItem(${JSON.stringify(`studywam-new-device-import-state:${encodeURIComponent(`${currentAccount}-other`)}`)})`), "started");
    assert.equal(await evaluate("document.querySelector('#backup-opened')?.textContent"), "已打开备份与恢复");
    const metrics = await evaluate("({width:innerWidth, scrollWidth:document.documentElement.scrollWidth})");
    assert.ok(metrics.scrollWidth <= width + 1, JSON.stringify(metrics));
    results.push({ width, theme, ...metrics, actions: "possible-missing / dismiss-once / account-isolation / open-backup passed" });
  }
  await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/new-device.html?theme=day&mode=equal&account=browser-no-signal&cache=${Date.now()}` });
  await waitFor("!!document.querySelector('#harness-ready')");
  await waitFor("document.querySelector('.msc-new-device-prompt') === null");
  await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/new-device.html?theme=day&mode=paid&account=browser-paid&cache=${Date.now()}` });
  await waitFor("!!document.querySelector('#harness-ready')");
  await waitFor("document.querySelector('.msc-new-device-prompt') === null");
  assert.deepEqual(exceptions, [], "Browser exceptions");
  console.log(JSON.stringify({ results, noSignal: "local data and cloud-synced plans stay silent" }, null, 2));
} finally {
  ws?.close();
  if (chrome.exitCode === null) {
    const exit = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill("SIGTERM");
    await exit;
  }
  await rm(profile, { recursive: true, force: true });
}
