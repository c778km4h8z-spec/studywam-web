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
    const timer = setTimeout(() => reject(new Error("Chrome startup timeout")), 45_000); let stderr = "";
    chrome.stderr.on("data", (data) => { stderr += String(data); const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/); if (match) { clearTimeout(timer); resolve(match[1]); } });
    chrome.once("error", reject); chrome.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}`)); });
  });
  ws = new WebSocket(endpoint); await new Promise<void>((resolve, reject) => { ws!.addEventListener("open", () => resolve(), { once: true }); ws!.addEventListener("error", reject, { once: true }); });
  let id = 0; const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>(); const errors: string[] = [];
  ws.addEventListener("message", (event) => { const message = JSON.parse(String(event.data)); if (message.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(message.params.exceptionDetails)); if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(JSON.stringify(message.params)); const handler = pending.get(message.id); if (!handler) return; clearTimeout(handler.timer); pending.delete(message.id); if (message.error) handler.reject(new Error(JSON.stringify(message.error))); else handler.resolve(message.result); });
  function send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> { const callId = ++id; return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(callId); reject(new Error(`CDP timeout: ${method}`)); }, 10_000); pending.set(callId, { resolve, reject, timer }); ws!.send(JSON.stringify({ id: callId, method, params, ...(sessionId ? { sessionId } : {}) })); }); }
  const { targetId } = await send("Target.createTarget", { url: "about:blank" }); const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }); const cdp = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId); await cdp("Page.enable"); await cdp("Runtime.enable");
  const evaluate = async (expression: string) => { const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  const waitFor = async (expression: string) => { const end = Date.now() + 30_000; while (Date.now() < end) { if (await evaluate(expression)) return; await new Promise((resolve) => setTimeout(resolve, 60)); } throw new Error(`DOM timeout: ${expression} ${await evaluate("document.body.innerText")} ${JSON.stringify(errors)}`); };
  const results: unknown[] = [];
  for(const width of [1280,390]) for(const theme of ["day","night"]) for(const locale of ["zh","en"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width,height:900,deviceScaleFactor:1,mobile:false });
    await cdp("Page.navigate", { url:`${baseUrl}/oauth/authorize?client_id=studywam-claude&scope=study:read%20study:write&theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('main.msc-card h1')");
    const state=await evaluate("({width:document.documentElement.scrollWidth,text:document.body.innerText,theme:document.querySelector('main').dataset.theme,paper:getComputedStyle(document.body).getPropertyValue('--paper').trim(),ink:getComputedStyle(document.querySelector('main')).color,headingInk:getComputedStyle(document.querySelector('main h1')).color,buttons:document.querySelectorAll('main button').length})");
    assert.ok(state.width<=width+1,JSON.stringify(state));assert.equal(state.buttons,2);assert.equal(state.theme,theme);assert.equal(state.paper==="#1A1815",theme==="night");
    assert.equal(state.ink,theme==="night"?"rgb(236, 228, 214)":"rgb(43, 38, 32)");assert.equal(state.headingInk,state.ink);
    assert.match(state.text,/Claude/);
    assert.match(state.text,locale==='zh'?/学习记忆可在对话中交给/:/learning memories can be sent/);
    assert.match(state.text,locale==='zh'?/可保存学习会话及题目附件/:/It can save learning sessions and question attachments/);
    assert.doesNotMatch(state.text,locale==='zh'?/关联账号不等于同意保存某项内容/:/Connecting does not approve an individual save/);
    assert.deepEqual(await evaluate("window.f12ReleaseCalls"),[]);
    await evaluate("document.fonts.ready.then(()=>true)");
    await evaluate("document.querySelectorAll('main button')[1].scrollIntoView({block:'center',behavior:'instant'});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");
    const shot=await cdp("Page.captureScreenshot",{format:"png"});
    await writeFile(`/tmp/f12-release-consent-${width}-${theme}-${locale}.png`,Buffer.from(shot.data,"base64"));
    const point=await evaluate("{const b=document.querySelectorAll('main button')[1];const r=b.getBoundingClientRect();({x:r.x+r.width/2,y:r.y+r.height/2,hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===b})}");
    assert.ok(point.x>=0&&point.x<width&&point.y>=0&&point.y<900&&point.hit,JSON.stringify(point));
    delete point.hit;
    await cdp("Input.dispatchMouseEvent",{type:"mousePressed",button:"left",clickCount:1,...point});
    await cdp("Input.dispatchMouseEvent",{type:"mouseReleased",button:"left",clickCount:1,...point});
    await waitFor("!!document.querySelector('[role=alert]')");
    assert.deepEqual(await evaluate("window.f12ReleaseCalls"),[{path:"/oauth/authorize",approve:false}]);
    await cdp("Page.navigate", { url:`${baseUrl}/?theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('.msc-home-composer textarea')");
    assert.ok(await evaluate("document.querySelectorAll('nav').length>0"));
    results.push({width,theme,locale,state});
  }
  const rootQuery=new URLSearchParams({response_type:"code",client_id:"studywam-claude",redirect_uri:"https://claude.ai/api/mcp/auth_callback",state:"local-root-state",code_challenge:"a".repeat(43),code_challenge_method:"S256",theme:"night",locale:"en"});
  await cdp("Page.navigate",{url:`${baseUrl}/?${rootQuery}`});
  await waitFor("document.querySelectorAll('main button').length===2");
  assert.match(await evaluate("document.body.innerText"),/Connecting does not approve an individual save/);
  assert.deepEqual(await evaluate("window.f12ReleaseCalls"),[]);
  await evaluate("document.querySelectorAll('main button')[1].click()");
  await waitFor("!!document.querySelector('[role=alert]')");
  assert.deepEqual(await evaluate("window.f12ReleaseCalls"),[{path:"/oauth/authorize",approve:false}]);
  assert.deepEqual(errors, [], JSON.stringify(errors)); console.log(JSON.stringify({ results,rootFallback:true }, null, 2));
} finally { ws?.close(); if (chrome.exitCode === null && chrome.signalCode === null) { const exit = new Promise((resolve) => chrome.once("exit", resolve)); chrome.kill("SIGTERM"); await exit; } await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }

process.exit(0);
