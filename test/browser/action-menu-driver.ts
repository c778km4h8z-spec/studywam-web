import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = await mkdtemp(join(tmpdir(), "studywam-action-menu-chrome-"));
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
  const errors: string[] = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(message.params.exceptionDetails));
    if (message.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(message.params.type)) {
      errors.push(JSON.stringify(message.params));
    }
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer); pending.delete(message.id);
    if (message.error) handler.reject(new Error(JSON.stringify(message.error))); else handler.resolve(message.result);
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
  const evaluate = async (expression: string) => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async (expression: string) => {
    const end = Date.now() + 10_000;
    while (Date.now() < end) {
      if (await evaluate(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`DOM timeout: ${expression}`);
  };
  const click = async (selector: string) => evaluate(`document.querySelector(${JSON.stringify(selector)})?.click(); true`);
  const results: unknown[] = [];
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: width === 390, maxTouchPoints: width === 390 ? 5 : 1 });
    await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/action-menu.html?theme=${theme}` });
    await waitFor("!!document.querySelector('#action-menu-ready')");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab" });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab" });
    const focused = await evaluate(`(() => { const e = document.activeElement; const s = getComputedStyle(e); return {
      trigger: e?.classList.contains('msc-action-menu-trigger'), outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth,
      height: e?.getBoundingClientRect().height || 0 }; })()`);
    assert.equal(focused.trigger, true, JSON.stringify({ width, theme, focused }));
    assert.equal(focused.outlineStyle, "solid", JSON.stringify({ width, theme, focused }));
    assert.equal(focused.outlineWidth, "2px", JSON.stringify({ width, theme, focused }));
    assert.equal(Math.round(focused.height), width === 390 ? 46 : 36);
    await click(".msc-action-menu-trigger");
    await waitFor("!!document.querySelector('[role=menu]')");
    await new Promise((resolve) => setTimeout(resolve, 220));
    const layout = await evaluate(`(() => {
      const menu = document.querySelector('[role=menu]'); const trigger = document.querySelector('.msc-action-menu-trigger');
      const mr = menu.getBoundingClientRect(); const tr = trigger.getBoundingClientRect();
      const primary = getComputedStyle(document.querySelector('.msc-btn-primary'));
      const rgb = value => value.match(/[\\d.]+/g).slice(0,3).map(Number);
      const lum = value => { const c=rgb(value).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4); return .2126*c[0]+.7152*c[1]+.0722*c[2]; };
      const l1=lum(primary.color), l2=lum(primary.backgroundColor);
      return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
        menu:{left:mr.left,right:mr.right,top:mr.top,bottom:mr.bottom,width:mr.width},
        trigger:{left:tr.left,right:tr.right,top:tr.top,bottom:tr.bottom}, cancel:getComputedStyle(document.querySelector('.msc-action-menu-cancel')).display,
        dangerColor:getComputedStyle(document.querySelector('.msc-action-menu-item.is-danger')).color,
        bodyColor:getComputedStyle(document.querySelector('.msc-app')).color,
        contrast:(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05), activeText:document.activeElement?.textContent?.trim() }; })()`);
    assert.ok(layout.scrollWidth <= layout.width + 1, JSON.stringify({ width, theme, layout }));
    assert.ok(layout.menu.left >= 0 && layout.menu.right <= width + 1, JSON.stringify({ width, theme, layout }));
    assert.ok(layout.contrast >= 4.5, JSON.stringify({ width, theme, layout }));
    assert.equal(layout.dangerColor, layout.bodyColor, JSON.stringify({ width, theme, layout }));
    if (width === 390) {
      assert.equal(layout.cancel, "flex");
      assert.ok(layout.menu.width >= 360 && layout.menu.bottom <= layout.height + 1 && layout.height - layout.menu.bottom <= 1, JSON.stringify(layout));
    } else {
      assert.equal(layout.cancel, "none");
      assert.ok(layout.menu.width <= 224 && layout.menu.top >= layout.trigger.bottom, JSON.stringify(layout));
    }
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown" });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown" });
    assert.equal(await evaluate("document.activeElement?.textContent?.trim()"), "移动到其他书本");
    await click(".msc-action-menu-backdrop");
    assert.equal(await evaluate("document.activeElement?.classList.contains('msc-action-menu-trigger')"), true);
    results.push({ width, theme, focused, layout });
  }
  assert.deepEqual(errors, [], JSON.stringify(errors));
  console.log(JSON.stringify({ results }, null, 2));
} finally {
  ws?.close();
  if (chrome.exitCode === null) {
    const exit = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill("SIGTERM"); await exit;
  }
  await rm(profile, { recursive: true, force: true });
}
