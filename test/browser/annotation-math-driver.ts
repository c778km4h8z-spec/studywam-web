import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = await mkdtemp(join(tmpdir(), "studywam-annotation-math-chrome-"));
const baseUrl = "http://127.0.0.1:5195";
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
  const results: unknown[] = [];
  const setText = (selector: string, value: string) => evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)});Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp("Page.navigate", { url: `${baseUrl}/?theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('.msc-home-composer textarea')");
    await evaluate("localStorage.clear();sessionStorage.clear()");
    await cdp("Page.navigate", { url: `${baseUrl}/?theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('.msc-home-composer textarea')");
    await setText('.msc-home-composer textarea', 'Expand $-A(2-t^2)$'); await evaluate("document.querySelector('.msc-home-send').click()");
    await waitFor("document.body.innerText.includes('Which operation') && !document.querySelector('.msc-line-item-pending')");
    await setText('.msc-chat-composer textarea', '-A t^2'); await evaluate("document.querySelector('.msc-chat-send').click()");
    await waitFor("!!document.querySelector('.paper-slip-note .katex') && !document.querySelector('.msc-line-item-pending')");
    const inspect = () => evaluate(`(() => {
      const note = document.querySelector('.paper-slip-note');
      const powers = [...note.querySelectorAll('.katex-html .msupsub')];
      const superscripts = powers.map(power => {
        const digit = [...power.querySelectorAll('.mord')].find(e => e.textContent === '2' && !e.children.length);
        return { top: digit?.getBoundingClientRect().top, baseTop: power.previousElementSibling?.getBoundingClientRect().top };
      });
      return { width: document.documentElement.scrollWidth, nav: !!document.querySelector('nav'),
        noteColor: getComputedStyle(note).color, zhu: getComputedStyle(note).getPropertyValue('--zhu').trim(),
        sidebarVisible: getComputedStyle(document.querySelector('.paper-solve-sidebar')).display !== 'none',
        annotationSources: [...note.querySelectorAll('annotation')].map(e => e.textContent),
        stepListCount: document.querySelectorAll('.paper-step-list').length, sidebarHeadings: document.querySelectorAll('.paper-solve-sidebar h2').length,
        superscripts, badNesting: !!note.querySelector('p > div'),
        visibleCaret: [...note.querySelectorAll('.katex-html')].some(e => e.textContent.includes('^2')) };
    })()`);
    const state = await inspect();
    assert.equal(await evaluate("window.annotationMathFixture.requests.at(-1).localeHeader"), locale);
    const noteText = await evaluate("document.querySelector('.paper-slip-note').innerText");
    assert.ok(noteText.includes(locale === 'en' ? 'Careful: ' : '小心：'));
    if (locale === 'en') assert.doesNotMatch(noteText, /[\u4e00-\u9fff]/);
    assert.ok(state.width <= width + 1, JSON.stringify(state)); assert.ok(state.nav);
    assert.deepEqual(state.annotationSources, ['-A(2-t^2)', '+At^2', '-A t^2']);
    assert.equal(state.stepListCount, 0); assert.equal(state.sidebarHeadings, 0);
    assert.equal(state.sidebarVisible, width === 1280);
    assert.equal(state.badNesting, false); assert.equal(state.visibleCaret, false);
    for (const power of state.superscripts) assert.ok(power.top < power.baseTop - 2, JSON.stringify(power));
    await evaluate("document.querySelector('.paper-slip-note').scrollIntoView({block:'center'})");
    const shot = await cdp("Page.captureScreenshot", {format:"png"});
    await writeFile(`/tmp/annotation-math-${width}-${theme}-${locale}.png`,Buffer.from(shot.data,"base64"));
    // Reopen through the real History route and its card, using persisted messages.
    await cdp("Page.navigate", {url:`${baseUrl}/history?theme=${theme}&locale=${locale}`});
    await waitFor("!!document.querySelector('.msc-history-card-open')");
    await evaluate("document.querySelector('.msc-history-card-open').click()");
    await waitFor("!!document.querySelector('.paper-slip-note .katex')");
    const reopened = await inspect();
    assert.deepEqual(reopened.annotationSources,state.annotationSources);
    assert.equal(reopened.stepListCount,0);
    assert.equal(await evaluate("window.annotationMathFixture.requests.length"),0,"history reopening must not call the model");
    const otherLocale = locale === 'en' ? 'zh' : 'en';
    await cdp("Page.navigate", {url:`${baseUrl}/history?theme=${theme}&locale=${otherLocale}`});
    await waitFor("!!document.querySelector('.msc-history-card-open')");
    await evaluate("document.querySelector('.msc-history-card-open').click()");
    await waitFor("!!document.querySelector('.paper-slip-note .katex')");
    assert.deepEqual((await inspect()).annotationSources,state.annotationSources);
    const switchedText = await evaluate("document.querySelector('.paper-slip-note').innerText");
    assert.ok(switchedText.includes(otherLocale === 'en' ? 'Careful: ' : '小心：'));
    assert.ok(switchedText.includes(locale === 'en' ? 'When expanding' : '通分展开后'), 'history content keeps its original language');
    assert.equal(await evaluate("window.annotationMathFixture.requests.length"),0,"language switch must not translate or regenerate history");
    results.push({width,theme,locale,state,historyReopened:true,localeSwitched:true});
  }
  assert.deepEqual(errors, [], JSON.stringify(errors)); console.log(JSON.stringify({ results }, null, 2));
} finally {
  ws?.close();
  if (chrome.exitCode === null && chrome.signalCode === null) {
    await new Promise<void>(resolve => {
      const timeout = setTimeout(() => { chrome.kill("SIGKILL"); }, 1500);
      chrome.once("exit", () => { clearTimeout(timeout); resolve(); });
      chrome.kill("SIGTERM");
    });
  }
  chrome.stderr?.destroy();
  chrome.unref();
  await rm(profile, { recursive: true, force: true });
}
// Native CDP sockets can keep Node alive after Chrome closes. Reached only after successful assertions and cleanup.
process.exit(0);
