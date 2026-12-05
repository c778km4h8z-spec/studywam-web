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
  let acceptDialog = false;
  const dialogs: string[] = [];
  ws.addEventListener("message", event => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Page.javascriptDialogOpening") {
      dialogs.push(message.params.message);
      void cdp("Page.handleJavaScriptDialog", { accept: acceptDialog });
    }
  });
  const results: unknown[] = [];
  for (const width of [1280,390]) for (const theme of ["day","night"]) for (const locale of ["zh","en"]) for (const accept of [false,true]) {
    acceptDialog = accept; dialogs.length = 0;
    await cdp("Emulation.setDeviceMetricsOverride", { width,height:900,deviceScaleFactor:1,mobile:false });
    await cdp("Page.navigate", { url: `${baseUrl}/?theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('.msc-home-composer textarea')");
    await evaluate(`(() => {
      const old = window.fetch; window.__receiptCalls = [];
      window.fetch = async (input,init) => {
        if (String(input).includes('/api/ask-claude')) {
          window.__receiptCalls.push(JSON.parse(init.body));
          if (window.__receiptCalls.at(-1).requestKey === window.__receiptCalls[0].requestKey) return Response.json({reason:'study_text_completed',error:'Previous answer completed'},{status:409});
        }
        return old(input,init);
      };
      const el=document.querySelector('.msc-home-composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'x + 2 = 5');
      el.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await evaluate("document.querySelector('.msc-home-send').click()");
    await waitFor(accept ? "window.__receiptCalls.length===2 && document.body.innerText.includes('Which operation')"
      : locale === "zh" ? "document.body.innerText.includes('此前的回答已完成')" : "document.body.innerText.includes('The previous answer is complete')");
    assert.equal(dialogs.length,1);
    assert.match(dialogs[0],locale === "zh" ? /再次消耗额度/ : /more credits/);
    const calls=await evaluate("window.__receiptCalls");
    assert.equal(calls.length,accept?2:1);
    assert.ok(calls[0].requestKey);
    if(accept) assert.notEqual(calls[0].requestKey,calls[1].requestKey);
    const state=await evaluate("({width:document.documentElement.scrollWidth,nav:document.querySelectorAll('nav').length})");
    assert.ok(state.width<=width+1); assert.ok(state.nav>0);
    const shot=await cdp("Page.captureScreenshot",{format:"png"});
    await writeFile(`/tmp/e11-${width}-${theme}-${locale}-${accept?'confirm':'cancel'}.png`,Buffer.from(shot.data,"base64"));
    results.push({width,theme,locale,accept,dialog:dialogs[0],requests:calls.length,state});
    if (!accept) {
      await waitFor("!!document.querySelector('.msc-ai-error button')");
      acceptDialog = true;
      await evaluate("document.querySelector('.msc-ai-error button').click()");
      await waitFor("window.__receiptCalls.length===3 && document.body.innerText.includes('Which operation')");
      const retried=await evaluate("window.__receiptCalls");
      assert.equal(dialogs.length,2);
      assert.equal(retried[0].requestKey,retried[1].requestKey);
      assert.notEqual(retried[1].requestKey,retried[2].requestKey);
    }
  }
  assert.deepEqual(errors, [], JSON.stringify(errors)); console.log(JSON.stringify({ results }, null, 2));
} finally { ws?.close(); if (chrome.exitCode === null) { const exit = new Promise((resolve) => chrome.once("exit", resolve)); chrome.kill("SIGTERM"); await exit; } await rm(profile, { recursive: true, force: true }); }
