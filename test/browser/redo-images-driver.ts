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
  for(const source of ["entry", "history"]) for(const width of [1280,1024,390]) for(const theme of ["day","night"]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:false});
    await cdp("Page.navigate",{url:`${baseUrl}/review?theme=${theme}&locale=en`});
    await waitFor("!!document.querySelector('.msc-review-row')");
    await evaluate(`(async()=>{
      const storage=await import('/src/localStudyStorage.ts');
      const canvas=document.createElement('canvas');canvas.width=300;canvas.height=150;
      const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,300,150);ctx.fillStyle='black';ctx.font='24px sans-serif';ctx.fillText('x + 2 = 5',40,80);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      await storage.saveWrongBookImage({ownerId:'notebooks-local-acceptance',id:'redo-good',blob});
      const key='studywam-account-v1:notebooks-local-acceptance:error-log';
      const entries=JSON.parse(localStorage.getItem(key));
      for (const entry of entries) {
        entry.problem='Question 1 (see the original image)';
        entry.imageIds=${source === 'entry' ? "['redo-good','redo-missing']" : '[]'};
        entry.historySessionId='redo-history-'+entry.id;
        await storage.saveHistorySession({id:entry.historySessionId,ownerId:'notebooks-local-acceptance',wrongBookEntryId:entry.id,
          subject:entry.subject,problem:entry.problem,updatedAt:new Date().toISOString(),completed:true,
          messages:[{role:'user',content:entry.problem,imageIds:['redo-good']},{role:'assistant',content:'PREVIOUS ANSWER MUST STAY HIDDEN'}]});
      }
      localStorage.setItem(key,JSON.stringify(entries));
    })()`);
    await evaluate("window.__beforeRedoReload=true");
    await cdp("Page.reload");await waitFor("!window.__beforeRedoReload");await waitFor("!!document.querySelector('.paper-review-row-start')");
    if (source === "entry") {
      await evaluate("document.querySelector('.paper-review-row-start').click()");
    } else {
      await evaluate("document.querySelector('.msc-review-start button').click()");

    }
    await waitFor("!!document.querySelector('.msc-redo-preparation img')");
    const state=await evaluate("({loaded:document.querySelector('.msc-redo-preparation img').naturalWidth>0,alert:!!document.querySelector('.msc-redo-preparation [role=alert]'),nav:document.querySelectorAll('nav').length,width:document.documentElement.scrollWidth})");
    assert.equal(await evaluate("document.querySelector('.msc-redo-start').disabled"),false);
    assert.ok(state.loaded);assert.equal(state.alert,source === "entry");
    assert.equal(await evaluate("document.body.innerText.includes('PREVIOUS ANSWER MUST STAY HIDDEN')"),false);assert.ok(state.nav>0);assert.ok(state.width<=width+1);
    await evaluate(`(async()=>{
      const canvas=document.createElement('canvas');canvas.width=300;canvas.height=150;
      const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,300,150);ctx.fillStyle='black';ctx.font='24px sans-serif';ctx.fillText('x = 5 - 2 = 3',25,80);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const files=new DataTransfer();files.items.add(new File([blob],'working.png',{type:'image/png'}));
      const input=document.querySelector('.msc-redo-preparation input[type=file]');input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await waitFor("document.querySelectorAll('.msc-redo-preparation img').length === 2 && !document.querySelector('.msc-redo-start').disabled");
    assert.ok(await evaluate("document.body.innerText.includes('Dictate what you remember')"));
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"));
    const shot=await cdp('Page.captureScreenshot',{format:'png'});
    await writeFile(`/tmp/redo-${source}-${width}-${theme}.png`,Buffer.from(shot.data,'base64'));
    await evaluate("document.querySelector('.msc-redo-start').scrollIntoView({block:'end'})");
    const recallShot=await cdp('Page.captureScreenshot',{format:'png'});
    await writeFile(`/tmp/redo-recall-${source}-${width}-${theme}.png`,Buffer.from(recallShot.data,'base64'));
    results.push({source,width,theme,...state});
  }
  assert.deepEqual(errors,[]);console.log(JSON.stringify(results,null,2));
} finally { ws?.close();chrome.kill('SIGTERM');await new Promise(resolve=>setTimeout(resolve,300));await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300}); }
