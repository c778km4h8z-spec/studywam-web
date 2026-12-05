import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = await mkdtemp(join(tmpdir(), "studywam-notebooks-chrome-"));
const baseUrl = process.env.NOTEBOOKS_BROWSER_URL || "http://127.0.0.1:5197";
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
  const output="docs/verification/motion-batch2";
  await mkdir(output,{recursive:true});
  const results: unknown[]=[];
  for(const width of [1280,390])for(const theme of ["day","night"]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:false});
    await cdp("Page.navigate",{url:`${baseUrl}/notebooks?theme=${theme}&locale=en`});
    await waitFor("document.querySelectorAll('.msc-notebook-cover-open').length >= 5");
    await evaluate("document.fonts.ready.then(()=>true)");
    assert.ok(await evaluate("!!document.querySelector('.msc-sidebar,.msc-bottom-nav,.msc-tab')"));
    await evaluate("{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('New book'));window.motionTrigger=b;b.focus();b.click();}");
    await waitFor("!!document.querySelector('.msc-notebook-modal input')");
    await waitFor("document.querySelector('.msc-notebook-modal').getAnimations().every(a=>a.playState==='finished')");
    assert.ok(await evaluate("document.querySelector('.msc-notebook-modal').contains(document.activeElement)"));
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"));
    const shot=await cdp("Page.captureScreenshot",{format:"png"});await writeFile(`${output}/${width}-${theme}-editor.png`,Buffer.from(shot.data,"base64"));
    await cdp("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    const closing=await evaluate("({phase:document.querySelector('.msc-notebook-modal-layer')?.dataset.presence,inert:document.querySelector('.msc-notebook-modal-layer')?.inert,focus:document.activeElement===window.motionTrigger,pointer:getComputedStyle(document.querySelector('.msc-notebook-modal-layer')).pointerEvents})");
    assert.deepEqual(closing,{phase:"exit",inert:true,focus:true,pointer:"none"});
    await evaluate("window.motionTrigger.click()");
    await waitFor("document.querySelector('.msc-notebook-modal-layer')?.dataset.presence==='enter'");
    await new Promise(resolve=>setTimeout(resolve,240));
    assert.ok(await evaluate("!!document.querySelector('.msc-notebook-modal')"));
    await evaluate("document.querySelector('.msc-notebook-modal-backdrop').click()");
    await waitFor("!document.querySelector('.msc-notebook-modal')");
    await evaluate("document.querySelector('.msc-action-menu-trigger').focus();document.querySelector('.msc-action-menu-trigger').click()");
    await waitFor("!!document.querySelector('.msc-action-menu')");
    await cdp("Input.dispatchKeyEvent",{type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
    assert.equal(await evaluate("document.querySelector('.msc-action-menu-layer')?.dataset.presence"),"exit");
    await waitFor("!document.querySelector('.msc-action-menu')");
    const nav=await evaluate("({name:getComputedStyle(document.querySelector('.msc-main-column>main')).viewTransitionName,header:getComputedStyle(document.querySelector('.msc-header')).viewTransitionName,supported:!!document.startViewTransition})");
    assert.equal(nav.name,"studywam-page");assert.equal(nav.header,"none");assert.equal(nav.supported,true);
    await evaluate("[...document.querySelectorAll('.msc-sidebar button,.msc-tab')].find(b=>b.textContent.trim().startsWith('Review')).click()");
    await waitFor("location.pathname==='/review'");
    assert.ok(await evaluate("!!document.querySelector('.msc-sidebar,.msc-bottom-nav,.msc-tab')"));
    results.push({width,theme,closing,nav,reopen:true});
  }
  await cdp("Page.navigate",{url:`${baseUrl}/mine?theme=day&locale=en&gift=eligible&ordinary=1`});
  await waitFor("!!document.querySelector('.max-gift-dialog')");
  await evaluate("document.querySelector('.max-gift-dialog > button').click()");
  assert.equal(await evaluate("document.querySelector('.max-gift-overlay')?.dataset.presence"),"exit");
  await waitFor("!document.querySelector('.max-gift-dialog')");
  await cdp("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]});
  await cdp("Page.navigate",{url:`${baseUrl}/notebooks?theme=night&locale=en`});
  await waitFor("document.querySelectorAll('.msc-notebook-cover-open').length >= 5");
  await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('New book')).click()");
  await waitFor("!!document.querySelector('.msc-notebook-modal')");
  assert.equal(await evaluate("document.querySelector('.msc-notebook-modal-layer').dataset.presence"),"static");
  await evaluate("document.querySelector('.msc-notebook-modal-backdrop').click()");
  assert.equal(await evaluate("!!document.querySelector('.msc-notebook-modal')"),false);
  assert.deepEqual(errors,[]);
  await writeFile(`${output}/checks.json`,JSON.stringify({results,reducedMotionImmediate:true,giftExit:true,errors},null,2)+"\n");
  console.log(JSON.stringify({results,reducedMotionImmediate:true,giftExit:true,errors},null,2));
} finally { ws?.close(); if (chrome.exitCode === null) { const exit = new Promise((resolve) => chrome.once("exit", resolve)); chrome.kill("SIGTERM"); await exit; } await rm(profile, { recursive: true, force: true }); }
