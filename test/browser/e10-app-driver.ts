import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";



const profile = await mkdtemp(join(tmpdir(), "studywam-e10-chrome-"));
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
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  let pageErrors: string[] = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") pageErrors.push(JSON.stringify(message.params.exceptionDetails));
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") pageErrors.push(JSON.stringify(message.params));
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer);
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(JSON.stringify(message.error)));
    else handler.resolve(message.result);
  });
  function send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    const callId = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(callId); reject(new Error(`CDP timeout: ${method}`)); }, 10_000);
      pending.set(callId, { resolve, reject, timer });
      ws!.send(JSON.stringify({ id: callId, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId);
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  const evaluate = async (expression: string) => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async (expression: string) => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (await evaluate(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw new Error(`DOM timeout: ${expression}`);
  };

  const output = new URL("../../docs/perf/e10-screenshots/", import.meta.url);
  await mkdir(output, { recursive: true });
  const results: unknown[] = [];
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    pageErrors = [];
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:5198/explain?theme=${theme}` });
    await waitFor("!!document.querySelector('#explain-problem-input') && !!document.querySelector('textarea')");
    await evaluate("Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '暂不导入')?.click()");
    await evaluate("Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '物理')?.click()");
    await evaluate(`(() => {
      const editor = document.querySelector('#explain-problem-input');
      editor.textContent = '一个物体从静止开始做匀加速直线运动，第 2 秒内的位移是 3 m，求加速度。';
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      const input = document.querySelector('textarea[aria-label="输入我的解题思路"]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '第 2 秒内位移等于前 2 秒位移减前 1 秒位移，所以 2a − 0.5a = 3，得到 a = 2 m/s²。');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor("!Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('检查我的讲解')).disabled");
    await evaluate("Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('检查我的讲解')).click()");
    await waitFor("!!document.querySelector('[aria-busy=\"true\"]')");
    await evaluate("window.__e10.advance()");
    await waitFor("document.querySelector('.msc-explain-stream-text')?.textContent.includes('能区分')");
    await evaluate("document.fonts.ready.then(() => true)");
    for (const state of ["streaming", "complete"]) {
      if (state === "complete") {
        await evaluate("window.__e10.finish()");
        await waitFor("!!document.querySelector('.msc-feedback-score') && !document.querySelector('[aria-busy=\"true\"]')");
      }
      const evidence = await evaluate(`(() => {
        const app = document.querySelector('.msc-app');
        return { width: innerWidth, theme: app?.getAttribute('data-theme'),
          text: document.body.innerText, overflow: document.documentElement.scrollWidth > innerWidth + 1,
          sidebar: !!document.querySelector('.msc-desktop-sidebar'),
          dock: !!document.querySelector('.msc-mobile-dock, .msc-bottom-nav, .msc-dock') };
      })()`);
      assert.equal(evidence.overflow, false, `horizontal overflow ${width}/${theme}/${state}`);
      assert.equal(evidence.theme, theme);
      assert.doesNotMatch(evidence.text, /绝不能显示|verdict|annotations|"score"/);
      if (state === "streaming") { assert.match(evidence.text, /正在生成反馈/); assert.match(evidence.text, /停止/); }
      else assert.match(evidence.text, /3\/4/);
      const screenshot = await cdp("Page.captureScreenshot", { format: "png" });
      const filename = `${width}-${theme}-${state}.png`;
      await writeFile(new URL(filename, output), Buffer.from(screenshot.data, "base64"));
      results.push({ width, theme, state, filename, overflow: evidence.overflow, errors: [...pageErrors] });
    }
    assert.deepEqual(pageErrors, []);
  }
  await writeFile(new URL("checks.json", output), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  await send("Browser.close");
} finally {
  ws?.close(); chrome.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
