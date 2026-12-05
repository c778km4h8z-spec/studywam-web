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
    await cdp("Page.navigate",{url:`${baseUrl}/review?theme=${theme}&locale=${locale}`});
    await waitFor("!!document.querySelector('.msc-review-page')");
    await evaluate(`(async()=>{
      const prefix='studywam-account-v1:notebooks-local-acceptance:';
      const entries=JSON.parse(localStorage.getItem(prefix+'error-log')).slice(0,2).map(e=>({...e,nextReview:'2026-01-01',status:'active',reviewCount:0,interval:1,repetition:0,explanation:'OLD STORED ANSWER',historySessionId:'older-'+e.id}));
      const storage=await import('/src/localStudyStorage.ts');
      for(const entry of entries) await storage.saveHistorySession({id:entry.historySessionId,ownerId:'notebooks-local-acceptance',wrongBookEntryId:entry.id,completed:true,subject:entry.subject,createdAt:'2026-09-01T12:00:00Z',messages:[{role:'user',content:'Original question'},{role:'assistant',content:'PREVIOUS ANSWER'}]});
      localStorage.setItem(prefix+'error-log',JSON.stringify(entries));window.__reload=true;
    })()`);
    await evaluate("(async()=>{const storage=await import('/src/review/reviewCheckpoint.ts');await storage.clearReviewCheckpoint('notebooks-local-acceptance');})()");
    await cdp('Page.reload'); await waitFor('!window.__reload'); await waitFor("!!document.querySelector('.msc-review-start button')");
    await evaluate("document.querySelector('.msc-review-start button').click()");
    await waitFor("!!document.querySelector('.msc-redo-preparation')");
    await evaluate(`(()=>{const input=document.querySelector('#redo-recall');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'THIS ATTEMPT');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    assert.equal(await evaluate("document.body.innerText.includes('PREVIOUS ANSWER')"),false);
    await evaluate("document.querySelector('.msc-redo-history-open').click()");
    await waitFor("!!document.querySelector('dialog[open]')");
    assert.ok(await evaluate("document.querySelector('dialog[open]').innerText.includes('PREVIOUS ANSWER')"));
    assert.ok(await evaluate("[...document.querySelectorAll('dialog[open] article')].every(article=>{const label=article.querySelector('.msc-redo-history-role').getBoundingClientRect();const body=article.querySelector('.msc-redo-history-message').getBoundingClientRect();return body.top>=label.bottom+7;})"));
    const historyShot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`/tmp/review-history-${locale}-${width}-${theme}.png`,Buffer.from(historyShot.data,'base64'));
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x:10,y:10,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:10,y:10,button:'left',clickCount:1});
    await waitFor("!document.querySelector('dialog[open]')");
    assert.equal(await evaluate("document.querySelector('#redo-recall').value"),'THIS ATTEMPT');
    await evaluate("document.querySelector('.msc-redo-history-open').click()");
    await waitFor("!!document.querySelector('dialog[open]')");
    await evaluate("document.querySelector('dialog[open] header button').click()");
    await waitFor("!document.querySelector('dialog[open]')");
    assert.equal(await evaluate("document.querySelector('#redo-recall').value"),'THIS ATTEMPT');
    const sizes=await evaluate(`(()=>{const a=document.querySelector('.msc-redo-recall-tools .msc-voice-input-button').getBoundingClientRect();const b=document.querySelector('.msc-redo-recall-tools > label').getBoundingClientRect();return {voice:[a.width,a.height],image:[b.width,b.height]};})()`);
    if(width===390){assert.ok(Math.abs(sizes.voice[0]-sizes.image[0])<1,JSON.stringify(sizes));assert.ok(Math.abs(sizes.voice[1]-sizes.image[1])<1,JSON.stringify(sizes));}
    await evaluate("document.querySelector('.msc-redo-explain').click()");
    await waitFor("!!document.querySelector('.msc-review-explain-controls') && !!document.querySelector('.msc-explanation-input')");
    assert.equal(await evaluate("document.querySelector('.msc-explanation-input').value"),'THIS ATTEMPT');
    assert.equal(await evaluate("document.querySelectorAll('.msc-review-explain-controls .msc-redo-verdict-actions').length"),0);
    await evaluate("document.querySelector('.msc-review-return-question').click()");
    await waitFor("!!document.querySelector('#redo-recall')");
    assert.equal(await evaluate("document.querySelector('#redo-recall').value"),'THIS ATTEMPT');
    const shot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`/tmp/review-input-${locale}-${width}-${theme}.png`,Buffer.from(shot.data,'base64'));
    await evaluate("document.querySelector('.msc-redo-explain').click()");
    await waitFor("!!document.querySelector('.msc-explanation-input')");
    await evaluate("document.querySelector('.msc-explain-page .msc-session-primary').click()");
    await waitFor("!!document.querySelector('.msc-review-explain-score') && !document.querySelector('.msc-review-explain-score').disabled");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:error-log'))[0].reviewCount"),0);
    const feedbackShot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`/tmp/review-explain-${locale}-${width}-${theme}.png`,Buffer.from(feedbackShot.data,'base64'));
    await evaluate("document.querySelector('.msc-review-explain-score').click()");
    await waitFor("!!document.querySelector('.msc-review-explain-controls .msc-redo-verdict-actions button')");
    await evaluate("const b=document.querySelector('.msc-review-explain-controls .msc-redo-verdict-actions button');b.click();b.click()");
    await waitFor("!!document.querySelector('#redo-recall') && document.querySelector('.msc-review-session-bar strong')?.innerText.includes('2')");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:error-log'))[0].reviewCount"),1);
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"));
    results.push({locale,width,theme,...sizes});
  }
  assert.deepEqual(errors,[]);console.log(JSON.stringify(results,null,2));
} finally { ws?.close();chrome.kill('SIGTERM');await new Promise(resolve=>setTimeout(resolve,300));await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300}); }
