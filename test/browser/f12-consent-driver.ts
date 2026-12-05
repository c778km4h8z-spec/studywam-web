import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = await mkdtemp(join(tmpdir(), "studywam-notebooks-chrome-"));
const baseUrl = process.env.NOTEBOOKS_BROWSER_URL || "http://127.0.0.1:5197";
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
  for(const width of [1280,390]) for(const theme of ["day","night"]) for(const locale of ["zh","en"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width,height:900,deviceScaleFactor:1,mobile:false });
    await cdp("Page.navigate", { url:`${baseUrl}/oauth/authorize?client_id=studywam-claude&scope=study:read%20study:write&theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('main.msc-card h1')");
    const state=await evaluate("({width:document.documentElement.scrollWidth,text:document.body.innerText,buttons:document.querySelectorAll('main button').length})");
    assert.ok(state.width<=width+1,JSON.stringify(state));assert.equal(state.buttons,2);
    assert.match(state.text,/Claude/);
    assert.match(state.text,locale==='zh'?/学习记忆可在对话中交给/:/learning memories can be sent/);
    assert.match(state.text,locale==='zh'?/不提供图片/:/Images are excluded/);
    const shot=await cdp("Page.captureScreenshot",{format:"png"});
    await writeFile(`/tmp/f12-consent-${width}-${theme}-${locale}.png`,Buffer.from(shot.data,"base64"));
    await cdp("Page.navigate", { url:`${baseUrl}/?theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('.msc-home-composer textarea')");
    assert.ok(await evaluate("document.querySelectorAll('nav').length>0"));
    results.push({width,theme,locale,state});
  }
  assert.deepEqual(errors, [], JSON.stringify(errors)); console.log(JSON.stringify({ results }, null, 2));
} finally { ws?.close(); if (chrome.exitCode === null) { const exit = new Promise((resolve) => chrome.once("exit", resolve)); chrome.kill("SIGTERM"); await exit; } await rm(profile, { recursive: true, force: true }); }
