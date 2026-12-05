import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the real ExplainPage/context resolver with synthetic account-scoped data.
const profile = await mkdtemp(join(tmpdir(), "studywam-w08-chrome-"));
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
  async function clickCase(id: string) {
    const rect = await evaluate(`(() => {
      const el = document.querySelector('[data-case=${JSON.stringify(id)}]');
      if (!el) throw new Error('missing case');
      el.scrollIntoView({block:'center'}); const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...rect, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...rect, button: "left", clickCount: 1 });
  }
  const results = [];
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/explain-context.html?theme=${theme}` });
    await waitFor("!!document.querySelector('.msc-explain-context')");
    const labels = await evaluate("[...document.querySelectorAll('.msc-explain-context .msc-tag')].map((node) => node.textContent.trim())");
    assert.match(labels.join(" "), /本题结束页/);
    const problemEditor = await evaluate("(() => { const editor = document.querySelector('#explain-problem-input'); return { role: editor?.getAttribute('role'), editable: editor?.getAttribute('contenteditable'), label: editor?.getAttribute('aria-label'), hasMath: Boolean(editor?.querySelector('.katex')), visibleText: editor?.innerText || '' }; })()");
    assert.equal(problemEditor.role, "textbox");
    assert.equal(problemEditor.editable, "true");
    assert.equal(problemEditor.label, "题目文字（可编辑）");
    assert.equal(problemEditor.hasMath, true);
    assert.doesNotMatch(problemEditor.visibleText, /\$|\\begin\{/);
    assert.equal(await evaluate("document.querySelector('textarea#explain-problem-input') === null"), true);
    assert.ok(await evaluate("document.querySelector('.msc-explain-context .katex') !== null"));
    for (const item of [["review", "统一复习", "卡片内容已带入"], ["wrong", "书本", "卡在确认幂函数法则"]]) {
      await clickCase(item[0]);
      await waitFor(`document.querySelector('.msc-explain-context .msc-tag')?.textContent.includes(${JSON.stringify(item[1])})`);
      assert.ok(await evaluate(`document.querySelector('.msc-explain-context')?.textContent.includes(${JSON.stringify(item[2])})`));
    }
    await clickCase("session");
    await waitFor("document.querySelector('.msc-explain-context .msc-tag')?.textContent.includes('本题结束页')");
    await clickCase("annotations");
    await waitFor("!!document.querySelector('.msc-explain-annotation-panel')");
    assert.ok(await evaluate("document.querySelector('.msc-explain-annotation-mark')?.textContent.includes('幂函数法则')"));
    assert.ok(await evaluate("document.querySelector('.msc-explain-annotation-card')?.textContent.includes('这里选择的规则')"));
    assert.ok(await evaluate("document.querySelector('.msc-explain-math-preview .katex') !== null"));
    const annotationA11y = await evaluate("(() => { const marker = document.querySelector('.msc-explain-annotation-marker'); const card = document.querySelector('.msc-explain-annotation-card'); const markerRect = marker?.getBoundingClientRect(); return { markerText: marker?.textContent?.trim(), markerLabel: marker?.getAttribute('aria-label'), markerControls: marker?.getAttribute('aria-controls'), markerWidth: markerRect?.width || 0, markerHeight: markerRect?.height || 0, cardControls: card?.getAttribute('aria-controls') }; })()");
    assert.equal(annotationA11y.markerText, "1");
    assert.match(annotationA11y.markerLabel || "", /第 1 条批注/);
    assert.equal(annotationA11y.markerControls, "explain-annotation-annotation-browser-1");
    assert.equal(annotationA11y.cardControls, "explain-source-annotation-annotation-browser-1");
    assert.ok(annotationA11y.markerWidth >= 46 && annotationA11y.markerHeight >= 46, JSON.stringify(annotationA11y));
    assert.ok(await evaluate("(() => { const math = document.querySelector('.msc-explain-math-preview .katex'); return Boolean(math?.querySelector('.katex-html') && math?.querySelector('.katex-mathml')); })()"));
    const metrics = await evaluate(`(() => ({width:innerWidth, scrollWidth:document.documentElement.scrollWidth, query:location.search, bodyInUrl:location.href.includes('f%28x%29')}))()`);
    assert.ok(metrics.scrollWidth <= width + 1, JSON.stringify(metrics));
    assert.equal(metrics.bodyInUrl, false);
    results.push({ width, theme, ...metrics, actions: "session/review/wrong context entrances / annotation layout passed" });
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
