import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = await mkdtemp(join(tmpdir(), "studywam-notebooks-chrome-"));
const baseUrl = process.env.NOTEBOOKS_BROWSER_URL || "http://127.0.0.1:5197";
const chrome = spawn(process.env.STUDYWAM_CHROME || "/usr/bin/chromium", ["--no-sandbox", "--disable-dev-shm-usage","--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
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
  await cdp("Network.setBlockedURLs",{urls:["https://*"]});
  const output="docs/verification/motion-batch4";await mkdir(output,{recursive:true});
  const results: unknown[]=[];
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) {
    await cdp("Emulation.setDeviceMetricsOverride", {width,height:1000,deviceScaleFactor:1,mobile:false});
    await cdp("Page.navigate",{url:`${baseUrl}/review?theme=${theme}&locale=en`});
    await waitFor("!!document.querySelector('.msc-review-page')");
    await evaluate(`(() => {
      const prefix='studywam-account-v1:notebooks-local-acceptance:';
      const entries=JSON.parse(localStorage.getItem(prefix+'error-log')).slice(0,2).map(e=>({...e,nextReview:'2026-01-01',status:'active',reviewCount:0,interval:1,repetition:0}));
      localStorage.setItem(prefix+'error-log',JSON.stringify(entries));
      const cards=JSON.parse(localStorage.getItem(prefix+'flashcards')).map(c=>({...c,nextReview:'2026-01-01',status:'active',reviewCount:0,front:'First line\\n'+'Long full question. '.repeat(20)+'END OF QUESTION'}));
      localStorage.setItem(prefix+'flashcards',JSON.stringify(cards));
      window.__reloading=true;
    })()`);
    await evaluate("(async()=>{const storage=await import('/src/review/reviewCheckpoint.ts');await storage.clearReviewCheckpoint('notebooks-local-acceptance');})()");
    await cdp('Page.reload'); await waitFor('!window.__reloading');
    await waitFor("!!document.querySelector('.msc-review-start button')");
    await evaluate("document.querySelector('.msc-review-start button').click()");
    await waitFor("!!document.querySelector('.msc-redo-preparation') && !!document.querySelector('.msc-review-session-bar')");
    await evaluate(`(() => {const input=document.querySelector('#redo-recall');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'I remember using balance');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await evaluate("document.querySelector('.msc-review-session-bar button').click()");
    await waitFor("!!document.querySelector('.msc-review-paused')");
    await evaluate("document.querySelector('.msc-review-paused button').click()");
    await waitFor("!!document.querySelector('#redo-recall')");
    assert.equal(await evaluate("document.querySelector('#redo-recall').value"),"I remember using balance");
    assert.ok(await evaluate("!!document.querySelector('nav') && document.documentElement.scrollWidth <= innerWidth + 1"));
    const shot=await cdp('Page.captureScreenshot',{format:'png'});
    await writeFile(`${output}/${width}-${theme}-review.png`,Buffer.from(shot.data,'base64'));
    await evaluate("document.querySelector('.msc-redo-start').click()");
    await waitFor("document.body.innerText.includes('Which operation would isolate x?') && !document.querySelector('.msc-redo-review-finish > button').disabled");
    if (width === 390) {
      const sizes = await evaluate(`(()=>{const a=document.querySelector('.msc-chat-image-button').getBoundingClientRect();const b=document.querySelector('.msc-chat-composer .msc-voice-input-button').getBoundingClientRect();return {image:[a.width,a.height],voice:[b.width,b.height]};})()`);
      assert.deepEqual(sizes.image, sizes.voice);
    }
    await evaluate("document.querySelector('.msc-redo-review-finish > button').click()");
    await waitFor("!!document.querySelector('.msc-redo-verdict-actions button')");
    await evaluate(`(() => {window.__storageWrite=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.endsWith(':error-log'))throw new DOMException('Full','QuotaExceededError');return window.__storageWrite.call(this,key,value);}; document.querySelector('.msc-redo-verdict-actions button').click();})()`);
    await waitFor("!!document.querySelector('#redo-verdict [role=alert]') || !!document.querySelector('#redo-verdict .msc-error-msg')");
    assert.ok(await evaluate("document.querySelector('.msc-review-session-bar').innerText.includes('Item 1 of 3')"));
    await evaluate("Storage.prototype.setItem=window.__storageWrite;const button=document.querySelector('.msc-redo-verdict-actions button');button.click();button.click()");
    await waitFor("!!document.querySelector('#redo-recall') && document.querySelector('.msc-review-session-bar')?.innerText.includes('Item 2 of 3')");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:error-log'))[0].reviewCount"),1);
    await evaluate("document.querySelectorAll('.msc-review-session-bar button')[1].click()");
    await waitFor("!!document.querySelector('.msc-review-card-front')");
    assert.ok(await evaluate("document.querySelector('.msc-review-card-front').textContent.includes('END OF QUESTION')"));
    await evaluate("document.querySelector('.msc-review-score-actions button').click()");
    await waitFor("!!document.querySelector('.msc-review-card-back')");
    await evaluate("Promise.all(document.getAnimations().map(a=>a.finished.catch(()=>{})))");
    if(width===390) {
      await evaluate("document.querySelector('.msc-review-score-actions').scrollIntoView({block:'center'});new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))");
      const scoreVisible=await evaluate("{const r=document.querySelector('.msc-review-score-actions .msc-btn-blue').getBoundingClientRect();({top:r.top,bottom:r.bottom,height:innerHeight})}");
      assert.ok(scoreVisible.top>=0 && scoreVisible.bottom<scoreVisible.height-100);
    }
    const cardShot=await cdp("Page.captureScreenshot",{format:"png"});await writeFile(`${output}/${width}-${theme}-card.png`,Buffer.from(cardShot.data,"base64"));
    await evaluate("document.querySelector('.msc-review-score-actions .msc-btn-blue').click()");
    await waitFor("!!document.querySelector('.msc-review-complete')");
    results.push({width,theme,result:await evaluate("document.querySelector('.msc-review-complete').innerText")});
  }
  // Two consecutive cards exercise outgoing/next-item coexistence and duplicate scoring prevention.
  await cdp("Page.navigate",{url:`${baseUrl}/review?theme=night&locale=en`});
  await waitFor("!!document.querySelector('.msc-review-page')");
  await evaluate(`(async()=>{
    const prefix='studywam-account-v1:notebooks-local-acceptance:';
    const template=JSON.parse(localStorage.getItem(prefix+'flashcards'))[0];
    localStorage.setItem(prefix+'error-log','[]');
    localStorage.setItem(prefix+'flashcards',JSON.stringify([0,1].map(i=>({...template,id:'motion-card-'+i,front:'Motion card '+i,nextReview:'2026-01-01',status:'active',reviewCount:0}))));
    const storage=await import('/src/review/reviewCheckpoint.ts');await storage.clearReviewCheckpoint('notebooks-local-acceptance');window.motionReload=true;
  })()`);
  await cdp('Page.reload');await waitFor("!window.motionReload && !!document.querySelector('.msc-review-start button')");
  await evaluate("document.querySelector('.msc-review-start button').click()");
  await waitFor("!!document.querySelector('.msc-review-card-front')");
  await evaluate("document.querySelector('.msc-review-score-actions button').click()");
  await waitFor("!!document.querySelector('.msc-review-card-back')");
  await evaluate("{const b=document.querySelector('.msc-review-score-actions .msc-btn-blue');b.click();b.click();}");
  await waitFor("document.querySelectorAll('.msc-review-player').length===2");
  const swap=await evaluate("({exit:document.querySelector('.msc-motion-row.is-leaving')?.inert,next:document.querySelector('.msc-motion-row.is-entering .msc-review-card-front')?.textContent,revealed:!!document.querySelector('.msc-motion-row.is-entering .msc-review-card-back'),counts:JSON.parse(localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:flashcards')).map(c=>c.reviewCount)})");
  assert.deepEqual(swap,{exit:true,next:'Motion card 1',revealed:false,counts:[1,0]});
  await waitFor("!document.querySelector('.msc-motion-row.is-leaving')");
  await cdp("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:"reduce"}]});
  await evaluate("document.querySelector('.msc-review-score-actions button').click()");
  await waitFor("!!document.querySelector('.msc-review-card-back')");
  assert.equal(await evaluate("document.querySelector('.msc-review-card-back').getAnimations().length"),0);
  await evaluate("document.querySelector('.msc-review-score-actions .msc-btn-blue').click()");
  await waitFor("!!document.querySelector('.msc-review-complete')");
  assert.equal(await evaluate("document.querySelectorAll('.msc-motion-row.is-leaving,.msc-review-player').length"),0);
  results.push({swap,reducedMotionImmediate:true});
  assert.deepEqual(errors,[]);await writeFile(`${output}/review-flow.json`,JSON.stringify({results,errors},null,2)+"\n");console.log(JSON.stringify(results,null,2));
} finally { ws?.close();chrome.kill('SIGTERM');await new Promise(resolve=>setTimeout(resolve,300));await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300}); }
