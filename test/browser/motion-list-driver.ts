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
  const output="docs/verification/motion-batch4";await mkdir(output,{recursive:true});
  const results:unknown[]=[];
  for(const width of [1280,390])for(const theme of ["day","night"]) {
    await cdp("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:false});
    await cdp("Page.navigate",{url:`${baseUrl}/notebooks?theme=${theme}&locale=en`});
    await waitFor("!!document.querySelector('.msc-notebook-cover')");
    // Reset only the dedicated synthetic fixture's records for each quadrant.
    await evaluate("localStorage.removeItem('studywam-account-v1:notebooks-local-acceptance:qa-seeded-v1');window.motionReload=true");
    await cdp("Page.reload");await waitFor("!window.motionReload && document.querySelectorAll('.msc-notebook-cover').length===5");
    await evaluate("document.fonts.ready.then(()=>true)");
    await waitFor("document.querySelectorAll('.msc-motion-row').length===5");
    await evaluate("document.querySelectorAll('.msc-notebook-cover .msc-action-menu-trigger')[4].click()");
    await waitFor("!!document.querySelector('[role=menu]')");
    await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent.includes('Delete')).click()");
    await waitFor("!!document.querySelector('.msc-notebook-modal .msc-btn-danger')");
    await evaluate("document.querySelector('.msc-notebook-modal .msc-btn-danger').click()");
    await waitFor("!!document.querySelector('.msc-motion-row.is-leaving')");
    const bookExit=await evaluate("({inert:document.querySelector('.msc-motion-row.is-leaving').inert,stored:JSON.parse(localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:notebooks-v1')).length,height:parseFloat(getComputedStyle(document.querySelector('.msc-motion-row.is-leaving')).height)})");
    assert.equal(bookExit.inert,true);assert.equal(bookExit.stored,4);assert.ok(bookExit.height>0);
    await waitFor("!document.querySelector('.msc-motion-row.is-leaving')");
    assert.equal(await evaluate("document.querySelectorAll('.msc-notebook-cover').length"),4);
    const shot=await cdp("Page.captureScreenshot",{format:"png"});await writeFile(`${output}/${width}-${theme}-shelf.png`,Buffer.from(shot.data,"base64"));
    await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('New book')).click()");
    await waitFor("!!document.querySelector('.msc-notebook-modal input')");
    await evaluate("{const input=document.querySelector('.msc-notebook-modal input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Motion new book');input.dispatchEvent(new Event('input',{bubbles:true}));}");
    await evaluate("[...document.querySelectorAll('.msc-notebook-modal button')].find(b=>b.textContent.includes('Create book')).click()");
    await waitFor("[...document.querySelectorAll('.msc-notebook-cover')].some(b=>b.textContent.includes('Motion new book'))");
    const created=await evaluate("[...document.querySelectorAll('.msc-notebook-cover')].find(b=>b.textContent.includes('Motion new book')).parentElement.classList.contains('is-entering')");assert.equal(created,true);
    await cdp("Page.navigate",{url:`${baseUrl}/notebooks/qa-book-0?theme=${theme}&locale=en`});
    await waitFor("!!document.querySelector('.paper-book-chapter.is-current .msc-action-menu-trigger')");
    // Existing single-item delete confirmation is cancellable; no new undo product behavior is invented.
    await evaluate("window.confirm=()=>false;document.querySelector('.paper-book-chapter.is-current .msc-action-menu-trigger').click()");
    await waitFor("!!document.querySelector('[role=menu]')");
    await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Delete').click()");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:error-log')).length"),9);
    await waitFor("!document.querySelector('[role=menu]')");
    await evaluate("window.confirm=()=>true;document.querySelector('.paper-book-chapter.is-current .msc-action-menu-trigger').click()");
    await waitFor("!!document.querySelector('[role=menu]')");
    await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Delete').click()");
    await waitFor("!!document.querySelector('.paper-book-chapter .msc-motion-row.is-leaving')");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:error-log')).length"),8);
    await waitFor("!document.querySelector('.msc-motion-row.is-leaving')");
    await cdp("Page.navigate",{url:`${baseUrl}/notebooks/qa-book-0?tab=cards&theme=${theme}&locale=en`});
    await waitFor("!!document.querySelector('.msc-flashcard .msc-action-menu-trigger')");
    await evaluate("window.confirm=()=>true;document.querySelector('.msc-flashcard .msc-action-menu-trigger').click()");
    await waitFor("!!document.querySelector('[role=menu]')");
    await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Delete').click()");
    await waitFor("!!document.querySelector('.msc-motion-row.is-leaving')");
    assert.equal(await evaluate("JSON.parse(localStorage.getItem('studywam-account-v1:notebooks-local-acceptance:flashcards')).length"),0);
    await waitFor("!document.querySelector('.msc-flashcard')");
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"));
    results.push({width,theme,bookExit,created:true,wrongDelete:true,cancelPreserved:true,lastCardExit:true});
  }
  assert.deepEqual(errors,[]);await writeFile(`${output}/lists.json`,JSON.stringify({results,errors},null,2)+"\n");console.log(JSON.stringify(results,null,2));
} finally { ws?.close(); if (chrome.exitCode === null) { const exit = new Promise((resolve) => chrome.once("exit", resolve)); chrome.kill("SIGTERM"); await exit; } await rm(profile, { recursive: true, force: true, maxRetries:5,retryDelay:100 }); }
