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

  const results: unknown[]=[];
  for (const locale of ["en", "zh"]) for (const width of [1280,390]) for (const theme of ["day","night"]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height:1000,deviceScaleFactor:1,mobile:false});
    await cdp("Page.navigate",{url:`${baseUrl}/mine?theme=${theme}&locale=${locale}&ordinary=1`});
    await waitFor("!!document.querySelector('.my-deletion button')");
    await evaluate(`window.__calls=0;window.__fixtureFetch=window.fetch;window.fetch=async(input,init)=>{
      if(String(input).includes('/api/account-status')&&JSON.parse(init?.body||'{}').action==='deleteSelf'){
        window.__calls++;if(window.__calls===1)return Response.json({error:'Fixture cleanup failed'},{status:503});
        await new Promise(resolve=>setTimeout(resolve,150));return Response.json({deleted:true});
      }return window.__fixtureFetch(input,init);
    };localStorage.setItem('studywam-account-v1:other-owner:error-log','[]');`);
    await evaluate("document.querySelector('.my-deletion button').click()");
    assert.equal(await evaluate('window.__calls'),0);
    await evaluate("document.querySelector('.my-deletion .community-actions button').click()");
    await waitFor("location.pathname.includes('backup') && !!document.querySelector('.msc-backup-page') && !document.querySelector('.my-deletion')");
    await evaluate(`[...document.querySelectorAll('.msc-sidebar-item,.msc-tab')].find(button=>button.innerText.trim()===${JSON.stringify(locale==='zh'?'我的':'Me')}).click()`);await waitFor("!location.pathname.includes('backup') && !!document.querySelector('.my-deletion button')");
    await evaluate("if(!document.querySelector('.my-deletion .community-actions'))document.querySelector('.my-deletion button').click()");
    await evaluate("document.querySelectorAll('.my-deletion .community-actions button')[1].click()");
    await waitFor("!!document.querySelector('#self-delete-confirmation')");
    assert.ok(await evaluate("document.querySelector('.my-deletion-confirm button').disabled"));
    await evaluate(`const input=document.querySelector('#self-delete-confirmation');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(locale==='zh'?'永久删除我的账号':'DELETE MY ACCOUNT')});input.dispatchEvent(new Event('input',{bubbles:true}));`);
    await waitFor("!document.querySelector('.my-deletion-confirm button').disabled");
    await evaluate("document.querySelector('.my-deletion-confirm').scrollIntoView({block:'center'})");
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"));
    const shot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`/tmp/account-delete-${locale}-${width}-${theme}.png`,Buffer.from(shot.data,'base64'));
    await evaluate("const b=document.querySelector('.my-deletion-confirm button');b.click();b.click()");
    await waitFor("document.querySelector('.restricted-page')?.innerText.includes('Fixture cleanup failed')");
    assert.equal(await evaluate('window.__calls'),1);
    assert.ok(await evaluate("!!localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:error-log')"));
    assert.ok(await evaluate("!document.querySelector('.msc-review-page') && !document.querySelector('.my-deletion')"));
    const failLocal = width===390 && theme==='night';
    if(failLocal) await evaluate("window.__remove=Storage.prototype.removeItem;Storage.prototype.removeItem=function(key){if(key.includes('notebooks-local-acceptance'))throw new Error('Fixture local cleanup failed');return window.__remove.call(this,key)}");
    await evaluate("document.querySelector('.restricted-page .msc-btn-red').click()");
    await waitFor("document.querySelector('.restricted-page h1')?.innerText==="+JSON.stringify(locale==='zh'?'账号已注销':'Account deleted'));
    assert.equal(await evaluate('window.__calls'),2);
    if(failLocal){ assert.ok(await evaluate("!!document.querySelector('.restricted-page [role=alert]')")); await evaluate("Storage.prototype.removeItem=window.__remove"); }
    else assert.equal(await evaluate("localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:error-log')"),null);
    assert.equal(await evaluate("localStorage.getItem('studywam-account-v1:other-owner:error-log')"),'[]');
    results.push({locale,width,theme,failLocal});
  }
  assert.deepEqual(errors,[]);console.log(JSON.stringify(results,null,2));
} finally { ws?.close();chrome.kill('SIGTERM');await new Promise(resolve=>setTimeout(resolve,300));await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300}); }
