import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs real SolvePage with synthetic data; does not use an account or call a provider.
const profile = await mkdtemp(join(tmpdir(), "studywam-w06-chrome-"));
const artifacts = await mkdtemp(join(tmpdir(), "studywam-w06-evidence-"));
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
  const pending = new Map<number, { resolve: (result: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const exceptions: string[] = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") exceptions.push(JSON.stringify(message.params.exceptionDetails));
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer); pending.delete(message.id);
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
  async function click(text: string) {
    const rect = await evaluate(`(() => {
      const button = [...document.querySelectorAll('button,summary')].find(el =>
        (el.textContent.trim() === ${JSON.stringify(text)} || el.getAttribute('aria-label') === ${JSON.stringify(text)}) && el.getClientRects().length);
      if (!button) throw new Error('Missing visible control: ' + ${JSON.stringify(text)});
      button.scrollIntoView({block:'center'});
      const r = button.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...rect, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...rect, button: "left", clickCount: 1 });
  }
  const results = [];
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/session-end.html?theme=${theme}` });
    await waitFor("document.querySelectorAll('.msc-session-end-steps li').length === 18");
    await evaluate("document.fonts.ready.then(() => true)");
    const metrics = await evaluate(`(() => {
      const s = document.querySelector('.msc-session-end-scroll');
      const a = document.querySelector('.msc-session-end-actions').getBoundingClientRect();
      const r = s.getBoundingClientRect();
      return {width:innerWidth, scrollWidth:document.documentElement.scrollWidth, actionsLeft:a.left, actionsRight:a.right,
        scrollTop:r.top, scrollBottom:r.bottom, height:innerHeight, renderedMath:!!document.querySelector('.msc-session-end-reflection .katex'),
        steps:document.querySelectorAll('.msc-session-end-steps li').length};
    })()`);
    assert.ok(metrics.scrollWidth <= width + 1, JSON.stringify(metrics));
    assert.ok(metrics.actionsLeft >= 0 && metrics.actionsRight <= width + 1, JSON.stringify(metrics));
    assert.ok(metrics.scrollBottom <= 845 && metrics.scrollTop >= 0, JSON.stringify(metrics));
    assert.equal(metrics.renderedMath, true);
    const topShot = await cdp("Page.captureScreenshot", { format: "png" });
    await writeFile(join(artifacts, `${width}-${theme}-top.png`), Buffer.from(topShot.data, "base64"));
    await click("查看这道题");
    assert.equal(await evaluate("!!document.querySelector('.msc-session-end-problem[open] .katex')"), true);
    await click("存进书本");
    await waitFor("!!document.querySelector('.msc-saved-msg')");
    await evaluate("document.querySelector('.msc-session-end-scroll').scrollTop = 100000");
    const bottomShot = await cdp("Page.captureScreenshot", { format: "png" });
    await writeFile(join(artifacts, `${width}-${theme}-bottom.png`), Buffer.from(bottomShot.data, "base64"));
    await click("继续这道题");
    await waitFor("!document.querySelector('.msc-session-end') && !!document.querySelector('.msc-chat-composer')");
    await click("本题操作");
    await click("标记本题完成");
    await waitFor("!!document.querySelector('.msc-session-end')");
    await click("换一题");
    await waitFor("!!document.querySelector('.msc-home-composer')");
    results.push({ width, theme, ...metrics, actions: "save / continue / end / next passed" });
  }
  assert.deepEqual(exceptions, [], "Browser exceptions");
  await writeFile(join(artifacts, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ artifacts, results }, null, 2));
} finally {
  ws?.close();
  if (chrome.exitCode === null) {
    const exit = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill("SIGTERM");
    await exit;
  }
  await rm(profile, { recursive: true, force: true });
}
