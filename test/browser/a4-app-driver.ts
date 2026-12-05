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
  const phase=process.env.A4_PHASE || "1";
  const paymentStates = process.env.A4_PAYMENT_STATE ? [process.env.A4_PAYMENT_STATE] : ["none", "created", "pending_review", "code_issued"];
  const results: unknown[] = [];
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) for (const paymentState of phase === "4" ? paymentStates : ["none"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp("Page.navigate", { url: `${baseUrl}/${phase === "3" ? "explain" : phase === "4" ? "subscription" : ""}?theme=${theme}&locale=${locale}&paystate=${paymentState}` });
    if(phase === "4") {
      await waitFor("document.querySelectorAll('.subscription-plan-tab').length >= 4");
      await evaluate("document.querySelectorAll('.subscription-plan-tab')[1].click()");
      await waitFor("!!document.querySelector('.payment-gate') && !document.querySelector('.payment-loading')");
      if(paymentState === "none") await evaluate("document.querySelector('.payment-qr-wrap img').dispatchEvent(new Event('error'))");
      if(paymentState === "created") {
        await evaluate(`(async () => {const canvas=document.createElement('canvas');canvas.width=20;canvas.height=20;canvas.getContext('2d').fillRect(0,0,20,20);const blob=await new Promise(resolve=>canvas.toBlob(resolve));const files=new DataTransfer();files.items.add(new File([blob],'proof.png',{type:'image/png'}));const el=document.querySelector('#payment-created-proof-input');el.files=files.files;el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
        await waitFor("!!document.querySelector('.payment-proof-preview')");
      }
      if(paymentState === "code_issued") {
        await evaluate(`(() => {const el=document.querySelector('#activation-code');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'MSC-AAAA-BBBB');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
        await evaluate("document.querySelector('.payment-code-row button').click()");
        await waitFor("!!document.querySelector('.payment-message-error')");
      }
      await evaluate("document.querySelector('.payment-gate').scrollIntoView({block:'start'})");
    } else if(phase === "3") {
      await waitFor("!!document.querySelector('.msc-explanation-input') && !!document.querySelector('.msc-visual-math-editor')");
      await evaluate(`(() => {const problem=document.querySelector('.msc-visual-math-editor');problem.textContent='x + 2 = 5';problem.dispatchEvent(new Event('input',{bubbles:true}));const el=document.querySelector('.msc-explanation-input');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'I subtracted two from both sides.');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      await evaluate("document.querySelector('.msc-session-primary').click()");
      await waitFor("!!document.querySelector('.msc-feedback-block')");
      await evaluate("document.querySelector('.msc-feedback-block-head').click()");
      for (const [selector, expected] of [[".msc-missed-item-actions button", "State why equality is preserved"], [".msc-feedback-block.next button.msc-btn-primary", "Explain the operation"]]) {
        await evaluate("document.querySelector('.paper-explain-followup').open=false");
        await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
        await waitFor("(() => {const rect=document.querySelector('.msc-followup-composer input').getBoundingClientRect();const dock=document.querySelector('.msc-tabs');const edge=dock && getComputedStyle(dock).display!=='none'?dock.getBoundingClientRect().top:900;return rect.top>=0 && rect.bottom<edge})()");
        const action=await evaluate("({open:document.querySelector('.paper-explain-followup').open,value:document.querySelector('.msc-followup-composer input').value,focused:document.activeElement===document.querySelector('.msc-followup-composer input'),top:document.querySelector('.msc-followup-composer input').getBoundingClientRect().top})");
        assert.equal(action.open,true);assert.ok(action.value.includes(expected));assert.equal(action.focused,true);assert.ok(action.top>=0 && action.top<900);
      }

    } else {
      await waitFor("!!document.querySelector('.msc-home-composer textarea')");
      await evaluate(`(() => {const el=document.querySelector('.msc-home-composer textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'x + 2 = 5');el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      if(phase === "2") {
        await evaluate("document.querySelector('.msc-home-send').click()");
        await waitFor("!!document.querySelector('.msc-solve-page.is-active') && document.body.innerText.includes('Which operation')");
      }
    }
    const state=await evaluate(`({width:document.documentElement.scrollWidth,composer:!!document.querySelector('.msc-home-composer'),nav:document.querySelectorAll('nav').length,text:document.body.innerText.slice(0,350)})`);
    assert.ok(state.width<=width+1,JSON.stringify(state));assert.ok(state.nav>0,JSON.stringify(state));
    const shot=await cdp("Page.captureScreenshot",{format:"png"});await writeFile(`/tmp/a4-solve-b${phase}-${width}-${theme}-${locale}-${paymentState}.png`,Buffer.from(shot.data,"base64"));
    if(phase === "4" && paymentState === "created") {
      await evaluate("document.querySelector('.payment-proof-preview').scrollIntoView({block:'center'})");
      const detail=await cdp("Page.captureScreenshot",{format:"png"});await writeFile(`/tmp/a4-payment-proof-${width}-${theme}-${locale}.png`,Buffer.from(detail.data,"base64"));
    }
    results.push({width,theme,locale,paymentState,state});
  }
  assert.deepEqual(errors, [], JSON.stringify(errors)); console.log(JSON.stringify({ results }, null, 2));
} finally { ws?.close(); if (chrome.exitCode === null) { const exit = new Promise((resolve) => chrome.once("exit", resolve)); chrome.kill("SIGTERM"); await exit; } await rm(profile, { recursive: true, force: true }); }
