import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fixtures = [
  "session-end",
  "review-queue",
  "explain-context",
  "new-device",
  "support-surfaces",
  "reading-position",
  "redo-preparation",
  "active-session",
] as const;

const profile = await mkdtemp(join(tmpdir(), "studywam-notebooks-batch3-chrome-"));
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

  const results: unknown[] = [];
  for (const fixture of fixtures) for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    pageErrors = [];
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: width === 390, maxTouchPoints: width === 390 ? 5 : 1 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/${fixture}.html?theme=${theme}` });
    await waitFor("document.readyState === 'complete' && document.body.innerText.trim().length > 20");
    await evaluate(`(() => {
      const existing = document.querySelector('.msc-app');
      if (existing) { existing.setAttribute('data-theme', ${JSON.stringify(theme)}); return; }
      const marker = document.createElement('div');
      marker.className = 'msc-app'; marker.dataset.theme = ${JSON.stringify(theme)};
      marker.setAttribute('aria-hidden', 'true'); marker.style.setProperty('display', 'none', 'important');
      document.body.append(marker);
    })()`);
    await evaluate("document.fonts.ready.then(() => true)");
    await new Promise((resolve) => setTimeout(resolve, 320));
    const layout = await evaluate(`(() => {
      const visibleButtons = [...document.querySelectorAll('.msc-btn')]
        .filter((button) => button.getClientRects().length && getComputedStyle(button).visibility !== 'hidden');
      return {
        width: innerWidth,
        theme: document.querySelector('.msc-app')?.getAttribute('data-theme') || null,
        documentScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        buttonCount: visibleButtons.length,
        shortestButton: visibleButtons.length ? Math.min(...visibleButtons.map((button) => button.getBoundingClientRect().height)) : null,
      };
    })()`);
    assert.equal(layout.width, width, JSON.stringify({ fixture, width, theme, layout }));
    assert.equal(layout.theme, theme, JSON.stringify({ fixture, width, theme, layout }));
    assert.ok(layout.documentScrollWidth <= width + 1 && layout.bodyScrollWidth <= width + 1,
      JSON.stringify({ fixture, width, theme, layout }));
    if (layout.shortestButton !== null) {
      assert.ok(layout.shortestButton >= (width === 390 ? 45.5 : 35.5),
        JSON.stringify({ fixture, width, theme, layout }));
    }
    assert.deepEqual(pageErrors, [], JSON.stringify({ fixture, width, theme, pageErrors }));
    results.push({ fixture, width, theme, ...layout });
  }
  console.log(JSON.stringify({ checks: results.length, fixtures: fixtures.length, results }, null, 2));
} finally {
  ws?.close();
  if (chrome.exitCode === null) {
    const exit = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill("SIGTERM");
    await exit;
  }
  await rm(profile, { recursive: true, force: true });
}
