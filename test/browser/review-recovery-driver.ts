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
  const saved = async (expression: string) => waitFor(`(async()=>{const {readReviewCheckpoint}=await import('/src/review/reviewCheckpoint.ts');const c=await readReviewCheckpoint('notebooks-local-acceptance');return ${expression};})()`);
  const reload = async () => { await evaluate("window.__refreshing=true"); await cdp('Page.reload'); await waitFor('!window.__refreshing'); await waitFor("!!document.querySelector('.msc-review-paused')"); };
  const resume = async () => { await evaluate("document.querySelector('.msc-review-paused button').click()"); await waitFor("!!document.querySelector('#redo-recall')"); };
  const typeRecall = async (value: string) => evaluate(`(()=>{const input=document.querySelector('#redo-recall');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  for(const width of [1280,390]) for(const theme of ["day","night"]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height:1000,deviceScaleFactor:1,mobile:false});
    await cdp("Page.navigate",{url:`${baseUrl}/review?theme=${theme}&locale=en`});
    await waitFor("!!document.querySelector('.msc-review-page')");
    await evaluate(`(async()=>{
      const prefix='studywam-account-v1:notebooks-local-acceptance:';
      const entries=JSON.parse(localStorage.getItem(prefix+'error-log')).slice(0,2).map((e,i)=>({...e,nextReview:'2026-01-01',status:'active',reviewCount:i===0?undefined:0,interval:1,repetition:0,imageIds:i===0?['recovery-image']:[]}));
      const canvas=document.createElement('canvas');canvas.width=200;canvas.height=120;canvas.getContext('2d').fillText('Original question',10,20);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const storage=await import('/src/localStudyStorage.ts');await storage.saveWrongBookImage({ownerId:'notebooks-local-acceptance',id:'recovery-image',blob});
      localStorage.setItem(prefix+'error-log',JSON.stringify(entries));
      localStorage.setItem(prefix+'flashcards',JSON.stringify([{id:'recovery-card',front:'Recall this',back:'Answer',nextReview:'2026-01-01',status:'active',reviewCount:0,interval:1,repetition:0,easiness:2.5}]));
      const checkpoint=await import('/src/review/reviewCheckpoint.ts');await checkpoint.clearReviewCheckpoint('notebooks-local-acceptance');window.__fresh=true;
    })()`);
    await cdp('Page.reload');await waitFor('!window.__fresh');await waitFor("!!document.querySelector('.msc-review-start button')");
    await evaluate("document.querySelector('.msc-review-start button').click()");await waitFor("!!document.querySelector('#redo-recall') && document.querySelector('.msc-redo-preparation img')?.naturalWidth>0");
    await typeRecall('SAVED RECALL');
    await evaluate(`(async()=>{const canvas=document.createElement('canvas');canvas.width=200;canvas.height=120;canvas.getContext('2d').fillText('Working on paper',10,20);const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));const files=new DataTransfer();files.items.add(new File([blob],'working.png',{type:'image/png'}));const input=document.querySelector('.msc-redo-recall-tools input');input.files=files.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await saved("c?.solve?.recall==='SAVED RECALL' && c.solve.attachments.length===1 && c.solve.images.length===1");
    await evaluate(`window.__transaction=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(...args){if(this.name==='studywam-review-local-v1'&&args[1]==='readwrite')throw new DOMException('Full','QuotaExceededError');return window.__transaction.apply(this,args);}`);
    await typeRecall('RETRY SAVED RECALL');await waitFor("!!document.querySelector('.msc-review-storage[role=alert]')");
    await evaluate("IDBDatabase.prototype.transaction=window.__transaction;document.querySelector('.msc-review-storage button').click()");
    await saved("c?.solve?.recall==='RETRY SAVED RECALL'");
    await reload();await resume();
    assert.equal(await evaluate("document.querySelector('#redo-recall').value"),'RETRY SAVED RECALL');
    await waitFor("document.querySelectorAll('.msc-redo-preparation img').length===2 && [...document.querySelectorAll('.msc-redo-preparation img')].every(image=>image.naturalWidth>0)");
    await evaluate("document.querySelector('.msc-redo-explain').click()");await waitFor("!!document.querySelector('.msc-explanation-input') && document.querySelectorAll('.msc-problem-editor-body img').length===2");
    await evaluate(`(()=>{const input=document.querySelector('.msc-explanation-input');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'EXPLAIN DRAFT');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await saved("c?.explain?.text==='EXPLAIN DRAFT' && c.explain.images.length===2 && !!c.explainLink");
    await reload();await resume();
    await evaluate("document.querySelector('.msc-redo-explain').click()");await waitFor("document.querySelector('.msc-explanation-input')?.value==='EXPLAIN DRAFT'");
    await evaluate("const toggle=document.querySelector('.msc-problem-bar-toggle-button');if(toggle?.getAttribute('aria-expanded')==='false')toggle.click()");
    await waitFor("document.querySelectorAll('.msc-problem-editor-body img').length===2 && [...document.querySelectorAll('.msc-problem-editor-body img')].every(image=>image.naturalWidth>0)");
    await evaluate("document.querySelector('.msc-review-return-question').click()");await waitFor("!!document.querySelector('#redo-recall')");
    const shot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`/tmp/review-recovery-${width}-${theme}.png`,Buffer.from(shot.data,'base64'));
    await saved("c?.solve?.recall==='RETRY SAVED RECALL'");
    await evaluate("window.switchFixtureOwner('review-other-owner')");
    await waitFor("!document.querySelector('#redo-recall') && !document.body.innerText.includes('EXPLAIN DRAFT') && !document.querySelector('.msc-review-session-bar')");
    await evaluate("window.switchFixtureOwner('notebooks-local-acceptance')");
    await waitFor("!!document.querySelector('.msc-review-paused')");await resume();
    assert.equal(await evaluate("document.querySelector('#redo-recall').value"),'RETRY SAVED RECALL');
    // Simulate a durable score committed just before the browser lost its cursor write.
    await saved("c?.queue?.currentIndex===0 && c.solve?.recall==='RETRY SAVED RECALL'");
    await evaluate(`const key='studywam-account-v1:notebooks-local-acceptance:error-log';const entries=JSON.parse(localStorage.getItem(key));entries[0].reviewCount=1;entries[0].nextReview='2099-01-01';localStorage.setItem(key,JSON.stringify(entries));`);
    await reload();await resume();
    assert.equal(await evaluate("document.querySelector('.msc-review-session-bar strong').innerText"),'Item 2 of 3');
    assert.equal(await evaluate("document.querySelector('#redo-recall').value"),'');
    await evaluate("document.querySelector('.msc-review-session-bar button').click()");await waitFor("!!document.querySelector('.msc-review-paused')");
    await evaluate("document.querySelectorAll('.msc-review-paused button')[1].click()");await waitFor("!!document.querySelector('.msc-review-complete')");
    const outcome=await evaluate("document.querySelector('.msc-review-complete').innerText");
    assert.ok(outcome.includes('Rated: 1') && outcome.includes('Unfinished: 2'),outcome);
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"));
    results.push({width,theme,outcome});
  }
  assert.deepEqual(errors,[]);console.log(JSON.stringify(results,null,2));
} finally { ws?.close();chrome.kill('SIGTERM');await new Promise(resolve=>setTimeout(resolve,300));await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300}); }
