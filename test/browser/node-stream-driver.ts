import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = await mkdtemp(join(tmpdir(), "studywam-node-stream-chrome-"));
const baseUrl = "http://127.0.0.1:5196";
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
let ws: WebSocket | undefined;
try {
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chrome startup timeout")), 15_000); let stderr = "";
    chrome.stderr.on("data", (data) => { stderr += String(data); const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    chrome.once("error", reject); chrome.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}`)); });
  });
  ws = new WebSocket(endpoint); await new Promise<void>((resolve, reject) => { ws!.addEventListener("open", () => resolve(), { once: true }); ws!.addEventListener("error", reject, { once: true }); });
  let id = 0; const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>(); const errors: string[] = [];
  ws.addEventListener("message", (event) => { const message = JSON.parse(String(event.data)); if (message.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(message.params.exceptionDetails)); if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(JSON.stringify(message.params)); const handler = pending.get(message.id); if (!handler) return; clearTimeout(handler.timer); pending.delete(message.id); if (message.error) handler.reject(new Error(JSON.stringify(message.error))); else handler.resolve(message.result); });
  function send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> { const callId = ++id; return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(callId); reject(new Error(`CDP timeout: ${method}`)); }, 10_000); pending.set(callId, { resolve, reject, timer }); ws!.send(JSON.stringify({ id: callId, method, params, ...(sessionId ? { sessionId } : {}) })); }); }
  const { targetId } = await send("Target.createTarget", { url: "about:blank" }); const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }); const cdp = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId); await cdp("Page.enable"); await cdp("Runtime.enable");
  const evaluate = async (expression: string) => { const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  const waitFor = async (expression: string) => { const end = Date.now() + 10_000; while (Date.now() < end) { if (await evaluate(expression)) return; await new Promise((resolve) => setTimeout(resolve, 60)); } throw new Error(`DOM timeout: ${expression} ${await evaluate("document.body.innerText")} ${JSON.stringify(errors)}`); };
  const results: unknown[] = [];
  const setText = (selector: string, value: string) => evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp("Page.navigate", { url: `${baseUrl}/?theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('.msc-home-composer textarea')");
    await evaluate("localStorage.clear();sessionStorage.clear()");
    await cdp("Page.navigate", { url: `${baseUrl}/?theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('.msc-home-composer textarea')");
    await setText('.msc-home-composer textarea', 'x + 2 = 5'); await evaluate("document.querySelector('.msc-home-send').click()");
    await waitFor("document.body.innerText.includes('Which operation') && !document.querySelector('.msc-line-item-pending')");
    await setText('.msc-chat-composer textarea', 'Subtract two from both sides'); await evaluate("document.querySelector('.msc-chat-send').click()");
    await waitFor("!!document.querySelector('.msc-node-annotation-edit')");
    assert.equal(await evaluate("document.querySelectorAll('.msc-working-line [data-node-state=stuck]').length"), 1);
    await evaluate("document.querySelector('.msc-node-annotation-edit').click()");
    await waitFor("!!document.querySelector('.msc-node-annotation-editor')");
    const state = await evaluate(`({width:document.documentElement.scrollWidth,nav:document.querySelectorAll('nav').length,body:document.querySelector('.msc-node-annotation-editor').getBoundingClientRect().toJSON()})`);
    assert.ok(state.width <= width + 1, JSON.stringify(state)); assert.ok(state.nav > 0);
    await evaluate("document.querySelector('.msc-node-annotation-editor').scrollIntoView({block:'center'})");
    const shot=await cdp("Page.captureScreenshot",{format:"png"});await writeFile(`/tmp/node-stream-${width}-${theme}-${locale}.png`,Buffer.from(shot.data,"base64"));
    await evaluate("(() => {const el=document.querySelector('.msc-node-annotation-editor select');el.value='open';el.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await evaluate("document.querySelector('.msc-node-annotation-actions button').click()");
    await waitFor("!document.querySelector('.msc-node-annotation-editor') && !!document.querySelector('.msc-node-annotation-note')");
    assert.equal(await evaluate("document.querySelectorAll('.msc-working-line [data-node-state=stuck]').length"), 0);
    await evaluate("document.querySelector('.msc-node-annotation-edit').click()");
    await evaluate("document.querySelector('.msc-node-annotation-actions button:last-child').click()");
    await waitFor("document.querySelectorAll('.msc-working-line [data-node-state=stuck]').length===1 && !document.querySelector('.msc-node-annotation-editor')");
    await evaluate("document.querySelector('.msc-chat-composer .msc-thinking-toggle').click()");
    await setText('.msc-chat-composer textarea', 'Now use high thinking'); await evaluate("document.querySelector('.msc-chat-send').click()");
    await waitFor("window.nodeStreamFixture.requests.length===3");
    assert.equal(await evaluate("window.nodeStreamFixture.requests[2].thinking"), true);
    await evaluate("document.querySelector('.msc-chat-composer .msc-thinking-toggle').click()");
    await waitFor("!document.querySelector('.msc-line-item-pending') && document.body.innerText.includes(" + JSON.stringify(locale === 'zh' ? '连接长时间没有回应' : "The connection hasn't responded") + ")");
    assert.equal(await evaluate("window.nodeStreamFixture.requests.length"), 3, "timeout must not generate again automatically");
    await setText('.msc-chat-composer textarea', 'New low thinking turn'); await evaluate("document.querySelector('.msc-chat-send').click()");
    await waitFor("window.nodeStreamFixture.requests.length===4 && !document.querySelector('.msc-line-item-pending')");
    assert.equal(await evaluate("window.nodeStreamFixture.requests[3].thinking"), false);
    results.push({width,theme,locale,state});
  }
  assert.deepEqual(errors, [], JSON.stringify(errors)); console.log(JSON.stringify({ results }, null, 2));
} finally {
  ws?.close();
  if (chrome.exitCode === null && chrome.signalCode === null) {
    await new Promise<void>(resolve => {
      const timeout = setTimeout(() => { chrome.kill("SIGKILL"); }, 1500);
      chrome.once("exit", () => { clearTimeout(timeout); resolve(); });
      chrome.kill("SIGTERM");
    });
  }
  chrome.stderr?.destroy();
  chrome.unref();
  await rm(profile, { recursive: true, force: true });
}
// Native CDP sockets can keep Node alive after Chrome closes. Reached only after successful assertions and cleanup.
process.exit(0);
