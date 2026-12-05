import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = await mkdtemp(join(tmpdir(), "studywam-notebooks-chrome-"));
const baseUrl = process.env.NOTEBOOKS_BROWSER_URL || "http://127.0.0.1:5198";
const chrome = spawn(process.env.STUDYWAM_CHROME || "/usr/bin/chromium", ["--no-sandbox", "--disable-dev-shm-usage", "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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
  await cdp("Network.enable");
  await cdp("Network.setBlockedURLs", {urls:["https://*"]});
  const output="docs/verification/motion-batch3";
  await mkdir(output,{recursive:true});
  const results:unknown[]=[];
  for(const width of [1280,390])for(const theme of ["day","night"]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:false});
    await cdp("Page.navigate",{url:`${baseUrl}/chat?theme=${theme}&locale=en&thinkMs=700`});
    await waitFor("!!document.querySelector('textarea')");
    await evaluate("document.fonts.ready.then(()=>true)");
    await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Not now')?.click()");
    await evaluate("{const t=document.querySelector('textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'How can I check my algebra reasoning?');t.dispatchEvent(new Event('input',{bubbles:true}));}");
    await waitFor("[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='Send'&&!b.disabled)");
    await evaluate("[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Send').click()");
    await waitFor("!!document.querySelector('.msc-line-item-pending')");
    await waitFor("!!document.querySelector('.msc-answer-enter')");
    const first=await evaluate("{window.motionAnswer=document.querySelector('.msc-answer-enter');window.motionAnimation=window.motionAnswer.getAnimations()[0];({text:window.motionAnswer.textContent,animation:window.motionAnimation?.animationName,pending:document.querySelector('.msc-line-item-pending')?.dataset.presence})}");
    assert.equal(first.animation,"msc-surface-in");
    await new Promise(resolve=>setTimeout(resolve,850));
    const streamed=await evaluate("({same:window.motionAnswer===document.querySelector('.msc-answer-enter'),animations:window.motionAnswer.getAnimations().filter(a=>a.playState==='running').length,pending:!!document.querySelector('.msc-line-item-pending'),caption:!!window.motionAnswer.querySelector('.msc-line-thought'),overflow:document.documentElement.scrollWidth>innerWidth+1})");
    assert.deepEqual(streamed,{same:true,animations:0,pending:false,caption:false,overflow:false});
    assert.ok(await evaluate("!!document.querySelector('.msc-sidebar,.msc-bottom-nav,.msc-tab')"));
    const shot=await cdp("Page.captureScreenshot",{format:"png"});await writeFile(`${output}/${width}-${theme}-chat.png`,Buffer.from(shot.data,"base64"));
    results.push({width,theme,first,streamed});
    // Start a fresh session through the actual page control before the next quadrant.
    await evaluate("[...document.querySelectorAll('button')].find(b=>/New chat/.test(b.textContent))?.click()");
  }
  await cdp("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]});
  await cdp("Page.navigate",{url:`${baseUrl}/chat?theme=night&locale=en`});
  await waitFor("!!document.querySelector('textarea')");
  assert.equal(await evaluate("document.querySelectorAll('.msc-answer-enter,.msc-student-enter,.msc-node-confirm').length"),0);
  assert.deepEqual(errors,[]);
  await writeFile(`${output}/checks.json`,JSON.stringify({results,reducedMotion:true,errors},null,2)+"\n");
  console.log(JSON.stringify({results,reducedMotion:true,errors},null,2));
} finally { ws?.close(); if (chrome.exitCode === null) { const exit = new Promise((resolve) => chrome.once("exit", resolve)); chrome.kill("SIGTERM"); await exit; } await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
