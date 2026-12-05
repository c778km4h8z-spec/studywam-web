// Chromium/CDP acceptance against the complete signed-out main.tsx application.
// Start demo-app-server.ts first; run again with DEMO_DISABLED=true for the off gate.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DemoAudit } from "./demo-app-bootstrap.ts";

const baseUrl = `http://127.0.0.1:${process.env.DEMO_PORT || 5199}`;
const outputDir = process.env.DEMO_SCREENSHOT_DIR || "docs/verification/t3";
const disabled = process.env.DEMO_DISABLED === "true";
const smokeOnly = process.env.DEMO_SMOKE === "true";
const chromeCandidates = [process.env.CHROME_BIN, "/usr/bin/chromium", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].filter(Boolean) as string[];
let chromePath = "";
for (const candidate of chromeCandidates) {
  try { await access(candidate); chromePath = candidate; break; } catch { /* Next installed browser. */ }
}
if (!chromePath) throw new Error("Chromium missing; set CHROME_BIN to its executable");
await mkdir(outputDir, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), "studywam-demo-chrome-"));
const chrome = spawn(chromePath, [
  "--headless=new", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let ws: WebSocket | undefined;
const errors: string[] = [];
const deniedNetwork: string[] = [];
const cancelledLocalInterceptions: string[] = [];
const results: Record<string, unknown>[] = [];
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

try {
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chromium startup timeout")), 15_000);
    let stderr = "";
    chrome.stderr.on("data", data => {
      stderr += String(data);
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once("error", reject);
    chrome.once("exit", code => { clearTimeout(timer); reject(new Error(`Chromium exited ${code}: ${stderr}`)); });
  });
  ws = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    ws!.addEventListener("open", () => resolve(), { once: true });
    ws!.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> => new Promise((resolve, reject) => {
    const callId = ++id;
    const timer = setTimeout(() => { pending.delete(callId); reject(new Error(`CDP timeout: ${method}`)); }, 15_000);
    pending.set(callId, { resolve, reject, timer });
    ws!.send(JSON.stringify({ id: callId, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  ws.addEventListener("message", event => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(message.params.exceptionDetails));
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(JSON.stringify(message.params));
    if (message.method === "Fetch.requestPaused") {
      const url = new URL(message.params.request.url);
      const blocked = url.origin !== baseUrl || /^\/(api(?:\/|$)|\.netlify(?:\/|$))/.test(url.pathname);
      if (blocked) deniedNetwork.push(url.href);
      void send(blocked ? "Fetch.failRequest" : "Fetch.continueRequest", {
        requestId: message.params.requestId, ...(blocked ? { errorReason: "BlockedByClient" } : {}),
      }, message.sessionId).catch(error => {
        // Navigation/HMR can cancel an allowed asset before its continuation arrives.
        // Blocked requests still fail the audit; all other protocol failures remain errors.
        if (!blocked && String(error).includes('"message":"Invalid InterceptionId."')) cancelledLocalInterceptions.push(url.href);
        else errors.push(String(error));
      });
    }
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer); pending.delete(message.id);
    if (message.error) handler.reject(new Error(JSON.stringify(message.error)));
    else handler.resolve(message.result);
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId);
  await cdp("Page.enable"); await cdp("Runtime.enable");
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  const evaluate = async (expression: string) => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async (expression: string, timeout = 15_000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await evaluate(expression)) return;
      await delay(60);
    }
    throw new Error(`DOM timeout: ${expression}\n${await evaluate("document.body.innerText")}\n${JSON.stringify(errors)}`);
  };
  const click = (selector: string) => evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)});if(!el)throw new Error('Missing control: '+${JSON.stringify(selector)});el.click();})()`);
  const screenshot = async (name: string) => {
    await evaluate("document.fonts.ready"); await delay(220);
    const { data } = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await writeFile(join(outputDir, `${name}.png`), Buffer.from(data, "base64"));
    return `${name}.png`;
  };
  const demoState = () => evaluate(`(() => {const el=document.querySelector('[data-demo-page]');return el?{visible:Number(el.dataset.demoVisibleSteps),total:Number(el.dataset.demoTotalSteps),status:el.dataset.demoStatus}:null;})()`);
  const layout = () => evaluate(`(() => {const root=document.querySelector('[data-demo-page]')||document.querySelector('.swam-cover');const rect=root.getBoundingClientRect();const elements=[...document.querySelectorAll('button,input')].filter(el=>el.getBoundingClientRect().width>0);return {documentWidth:document.documentElement.scrollWidth,viewport:innerWidth,rootWidth:rect.width,theme:root.dataset.theme,locale:document.documentElement.lang,sidebar:!!document.querySelector('.demo-sidebar'),controls:!!document.querySelector('.demo-controls'),focus:document.activeElement?.tagName,smallControls:elements.filter(el=>el.getBoundingClientRect().height<24).map(el=>el.textContent),horizontalOverflow:[...root.querySelectorAll('*')].filter(el=>getComputedStyle(el).position!=='absolute'&&el.getBoundingClientRect().width>0&&el.getBoundingClientRect().right>innerWidth+1).map(el=>el.className).slice(0,8)};})()`);
  const cleanAudit = async () => {
    const audit = await evaluate("window.demoAudit") as DemoAudit;
    assert.deepEqual(audit.apiRequests, [], "Demo attempted an API request");
    assert.deepEqual(audit.externalRequests, [], "Demo attempted an external request");
    assert.deepEqual(audit.authMutations, [], "Demo mutated auth");
    assert.deepEqual(audit.indexedDbWrites, [], "Demo wrote learning IndexedDB");
    assert.deepEqual(audit.indexedDbOpens, [], "Demo accessed learning IndexedDB");
    assert.deepEqual(audit.indexedDbSchemaChanges, [], "Demo changed an IndexedDB schema");
    const learningWrites = audit.storageWrites.filter(write => write.area !== "session" || write.operation !== "setItem" || write.key !== "swam-cover-seen");
    assert.deepEqual(learningWrites, [], "Demo wrote browser learning storage");
    assert.deepEqual(deniedNetwork, [], "Browser attempted a blocked API/external request");
    return audit;
  };
  const widths = smokeOnly ? [390] : [1280, 390];
  const themes = smokeOnly ? ["night"] : ["day", "night"];
  const locales = smokeOnly ? ["en"] : ["zh", "en"];
  for (const width of widths) for (const theme of themes) for (const locale of locales) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width === 390 });
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await cdp("Page.navigate", { url: `${baseUrl}/?theme=${theme}&locale=${locale}` });
    await waitFor("!!document.querySelector('#auth-email')");
    const authLayout = await layout();
    assert.ok(authLayout.documentWidth <= width + 1, JSON.stringify(authLayout));
    assert.equal(authLayout.theme, theme);
    assert.equal(authLayout.locale, locale === "zh" ? "zh-CN" : "en");
    assert.ok(await evaluate("!!document.querySelector('.swam-android-download__link')"));
    if (disabled) {
      assert.equal(await evaluate("!!document.querySelector('[data-demo-entry]')"), false);
      results.push({ width, theme, locale, flagEnabled: false, authLayout, audit: await cleanAudit(), screenshot: await screenshot(`flag-off-${width}-${theme}-${locale}`) });
      continue;
    }
    await waitFor("!!document.querySelector('[data-demo-entry]')");
    const authShot = await screenshot(`auth-${width}-${theme}-${locale}`);
    // Enter using the keyboard so pointer-only handling cannot pass the check.
    await evaluate("document.querySelector('[data-demo-entry]').focus()");
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", text: "\r", unmodifiedText: "\r", windowsVirtualKeyCode: 13 });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await waitFor("!!document.querySelector('[data-demo-page]')");
    assert.ok(await evaluate("document.querySelector('[data-demo-page]').contains(document.activeElement)"), "Opening demo must move keyboard focus into it");
    for (const subject of ["math", "physics", "chemistry"]) {
      await click(`[data-demo-subject=${subject}]`);
      await waitFor("Number(document.querySelector('[data-demo-page]').dataset.demoVisibleSteps)>0");
      const initial = await demoState();
      assert.ok(initial.total > 1 && initial.visible < initial.total, JSON.stringify(initial));
      // Pause, then resume and observe the actual timer before manual sentence checks.
      if (initial.status === "playing") await click("[data-demo-play]");
      await waitFor("document.querySelector('[data-demo-page]').dataset.demoStatus==='paused'");
      const paused = await demoState();
      await delay(1800);
      assert.equal((await demoState()).visible, paused.visible, "Paused replay advanced");
      await click("[data-demo-play]");
      await waitFor(`Number(document.querySelector('[data-demo-page]').dataset.demoVisibleSteps)>${paused.visible}`);
      await click("[data-demo-play]");
      await waitFor("document.querySelector('[data-demo-page]').dataset.demoStatus==='paused'");
      await click("[data-demo-restart]");
      await waitFor("Number(document.querySelector('[data-demo-page]').dataset.demoVisibleSteps)===1");
      const restarted = await demoState();
      if (restarted.status === "playing") await click("[data-demo-play]");
      const startShot = await screenshot(`${subject}-start-${width}-${theme}-${locale}`);
      let naturalPlayback: Record<string, unknown> | undefined;
      if (!smokeOnly && width === 1280 && theme === "day" && locale === "zh" && subject === "math") {
        const startedAt = Date.now();
        await click("[data-demo-play]");
        await waitFor("document.querySelector('[data-demo-page]').dataset.demoStatus==='complete'", 30_000);
        naturalPlayback = { elapsedMs: Date.now() - startedAt, state: await demoState() };
        assert.ok(Number(naturalPlayback.elapsedMs) < 30_000, "Natural sample exceeded the 30 second first impression budget");
        await click("[data-demo-restart]");
        await waitFor("Number(document.querySelector('[data-demo-page]').dataset.demoVisibleSteps)===1");
        await click("[data-demo-play]");
        await waitFor("document.querySelector('[data-demo-page]').dataset.demoStatus==='paused'");
      }
      // Exercise every individual next-sentence transition; no fixture-only timer override.
      const steps: number[] = [(await demoState()).visible];
      let teachingShot: string | undefined;
      let diagramShot: string | undefined;
      while ((await demoState()).status !== "complete") {
        const before = await demoState();
        assert.ok(steps.length <= before.total + 1, "Replay failed to reach complete state");
        await click("[data-demo-next]");
        await waitFor(`Number(document.querySelector('[data-demo-page]').dataset.demoVisibleSteps)===${before.visible + 1}`);
        steps.push((await demoState()).visible);
        if (before.visible + 1 === 8) {
          teachingShot = await screenshot(`${subject}-teaching-${width}-${theme}-${locale}`);
          if (subject === "physics") {
            await waitFor("!!document.querySelector('.msc-diagram[data-state=done]')");
            await click(".msc-diagram-actions button[aria-haspopup=dialog]");
            await waitFor("!!document.querySelector('.msc-diagram-modal')");
            assert.ok(await evaluate("document.querySelector('.msc-diagram-modal').contains(document.activeElement)"), "Diagram dialog must receive focus");
            diagramShot = await screenshot(`physics-diagram-${width}-${theme}-${locale}`);
            await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
            await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
            await waitFor("!document.querySelector('.msc-diagram-modal')");
          }
        }
      }
      assert.deepEqual(steps, Array.from({ length: (await demoState()).total }, (_, index) => index + 1));
      assert.ok(await evaluate("document.querySelectorAll('[data-node-state=stuck]').length>0"), "Missing recorded student misconception");
      assert.ok(await evaluate("document.querySelectorAll('.msc-working-line [data-node-state=got_it]').length>0"), "Missing student-earned transcript node state");
      assert.ok(await evaluate("!!document.querySelector('[data-demo-signup]')"), "Completion must offer signup");
      await waitFor("(() => {const button=document.querySelector('[data-demo-signup]').getBoundingClientRect();const scroll=document.querySelector('.msc-conversation-scroll').getBoundingClientRect();const body=document.querySelector('.demo-body').getBoundingClientRect();const controls=document.querySelector('.demo-controls').getBoundingClientRect();const visible=Math.max(0,Math.min(button.bottom,scroll.bottom,body.bottom,controls.top)-Math.max(button.top,scroll.top,body.top));return visible+1>=button.height;})()", 4000);
      assert.equal(await evaluate("document.querySelectorAll('.paper-step-list').length"), 0, "The right column no longer lists steps");
      assert.equal(await evaluate("document.querySelectorAll('.msc-line-margin,.msc-line-ordinal,.paper-pencil-spine').length"), 0, "Completed demo does not create legacy timeline nodes");
      const formulas = await evaluate("[...document.querySelectorAll('.katex-mathml')].map(el=>({position:getComputedStyle(el).position,width:el.getBoundingClientRect().width}))");
      assert.ok(formulas.length > 0, "Sample does not exercise the real formula renderer");
      assert.ok(formulas.every((formula: { position: string; width: number }) => formula.position === "absolute" && formula.width <= 2), "KaTeX CSS missing: accessible MathML is duplicated visibly");
      assert.equal(await evaluate("document.querySelectorAll('.katex-error').length"), 0, "Sample contains an invalid formula");
      const finalLayout = await layout();
      assert.ok(finalLayout.documentWidth <= width + 1, JSON.stringify(finalLayout));
      assert.deepEqual(finalLayout.horizontalOverflow, [], "Demo clips horizontally overflowing content");
      assert.ok(finalLayout.sidebar && finalLayout.controls, "Full demo shell is missing sidebar/bottom controls");
      const endShot = await screenshot(`${subject}-complete-${width}-${theme}-${locale}`);
      await click("[data-demo-restart]");
      await waitFor("Number(document.querySelector('[data-demo-page]').dataset.demoVisibleSteps)===1");
      await click("[data-demo-skip]");
      await waitFor("document.querySelector('[data-demo-page]').dataset.demoStatus==='complete'");
      results.push({ width, theme, locale, subject, authShot, startShot, teachingShot, diagramShot, endShot, initial, paused, steps, naturalPlayback, formulas: formulas.length, finalLayout, audit: await cleanAudit() });
    }
    await click("[data-demo-signup]");
    await waitFor("!!document.querySelector('#auth-confirm-password')");
    assert.ok(await evaluate("document.activeElement?.id==='auth-email'"), "Signup should focus the email field");
    await click("[data-demo-entry]");
    await waitFor("!!document.querySelector('[data-demo-page]')");
    await click("[data-demo-back]");
    await waitFor("!!document.querySelector('#auth-confirm-password')");
    assert.ok(await evaluate("document.activeElement?.matches('[data-demo-entry]')"), "Back should restore focus to demo entry");
    await cleanAudit();
    // Reduced-motion entry remains controllable and does not auto-play.
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await click("[data-demo-entry]");
    await waitFor("!!document.querySelector('[data-demo-page]')");
    assert.equal((await demoState()).status, "paused");
    const reducedBefore = await demoState();
    await delay(1800);
    assert.equal((await demoState()).visible, reducedBefore.visible);
    await click("[data-demo-next]");
    await waitFor(`Number(document.querySelector('[data-demo-page]').dataset.demoVisibleSteps)===${reducedBefore.visible + 1}`);
    await click("[data-demo-skip]");
    await waitFor("document.querySelector('[data-demo-page]').dataset.demoStatus==='complete'");
    const animatedElements = await evaluate("[...document.querySelector('[data-demo-page]').querySelectorAll('*')].filter(el=>{const cs=getComputedStyle(el);return cs.animationName!=='none'&&parseFloat(cs.animationDuration)>0.001}).map(el=>el.className)");
    assert.deepEqual(animatedElements, [], "Reduced-motion replay retains animated elements");
    results.push({ width, theme, locale, reducedMotion: true, signupAndBack: true, keyboardEntry: true, pausedWithoutAdvance: true, animatedElements, screenshot: await screenshot(`reduced-motion-${width}-${theme}-${locale}`), audit: await cleanAudit() });
    if (width === 390 && locale === "en" && (smokeOnly || theme === "day")) {
      const safeArea = await evaluate(`(() => {const root=document.querySelector('[data-demo-page]');for(const [side,value] of Object.entries({top:44,right:0,bottom:34,left:0}))root.style.setProperty('--msc-safe-'+side,value+'px');return new Promise(resolve=>requestAnimationFrame(()=>{const header=document.querySelector('.demo-header button').getBoundingClientRect();const buttons=[...document.querySelectorAll('.demo-controls button')].map(el=>el.getBoundingClientRect());const scroll=document.querySelector('.msc-conversation-scroll');resolve({top:44,bottom:34,headerTop:header.top,controlBottom:Math.max(...buttons.map(rect=>rect.bottom)),viewportHeight:innerHeight,conversationHeight:scroll.clientHeight});}));})()`);
      assert.ok(safeArea.headerTop >= 44, JSON.stringify(safeArea));
      assert.ok(safeArea.controlBottom <= safeArea.viewportHeight - 34, JSON.stringify(safeArea));
      assert.ok(safeArea.conversationHeight > 0, JSON.stringify(safeArea));
      results.push({ width, theme, locale, syntheticSafeArea: safeArea, screenshot: await screenshot(`safe-area-${width}-${theme}-${locale}`), audit: await cleanAudit() });
      await evaluate("(() => {const root=document.querySelector('[data-demo-page]');for(const side of ['top','right','bottom','left'])root.style.removeProperty('--msc-safe-'+side);})()");
      // Synthetic text-only magnification exercises fixed-pixel fonts too. No product CSS changes.
      const magnify = () => evaluate(`(() => {const root=document.querySelector('[data-demo-page]');const elements=[root,...root.querySelectorAll('*')].filter(el=>el instanceof HTMLElement);for(const el of elements)if(el.dataset.demoQaFontSize)el.style.setProperty('font-size',el.dataset.demoQaFontSize+'px','important');const fonts=elements.map(el=>[el,parseFloat(getComputedStyle(el).fontSize)]);for(const [el,size] of fonts){el.dataset.demoQaFontSize=String(size);el.style.setProperty('font-size',size*2+'px','important');}return {scale:2,elements:fonts.length};})()`);
      const magnified = await magnify();
      await delay(220);
      const zoomLayout = await layout();
      assert.ok(zoomLayout.documentWidth <= width + 1, JSON.stringify(zoomLayout));
      assert.ok(await evaluate("document.querySelector('.msc-conversation-scroll').clientHeight>=120"), "Text magnification leaves no readable conversation area");
      await click("[data-demo-restart]");
      await waitFor("Number(document.querySelector('[data-demo-page]').dataset.demoVisibleSteps)===1");
      await click("[data-demo-skip]");
      await waitFor("document.querySelector('[data-demo-page]').dataset.demoStatus==='complete'");
      await magnify(); // Include completion nodes newly mounted by replay/skip.
      const scroller = await evaluate("(() => {const el=document.querySelector('.msc-conversation-scroll');el.scrollTop=el.scrollHeight;const body=document.querySelector('.demo-body');body.scrollTop=body.scrollHeight;const sr=el.getBoundingClientRect();const br=body.getBoundingClientRect();const controls=document.querySelector('.demo-controls').getBoundingClientRect();const heading=document.querySelector('.demo-heading');const main=document.querySelector('.demo-main');const rect=selector=>document.querySelector(selector).getBoundingClientRect().toJSON();return {height:el.clientHeight,scrollHeight:el.scrollHeight,scrollTop:el.scrollTop,bodyScrollTop:body.scrollTop,visibleConversationHeight:Math.max(0,Math.min(sr.bottom,br.bottom)-Math.max(sr.top,br.top)),controlsBottom:controls.bottom,viewportHeight:innerHeight,headingRect:heading.getBoundingClientRect().toJSON(),titleRect:rect('.demo-heading h1'),descriptionRect:rect('.demo-heading p'),mainRect:main.getBoundingClientRect().toJSON(),sidebarRect:rect('.demo-sidebar'),scrollerRect:sr.toJSON(),bodyRect:br.toJSON(),bodyGridRows:getComputedStyle(body).gridTemplateRows,mainGridRows:getComputedStyle(main).gridTemplateRows,mainHeight:getComputedStyle(main).height};})()");
      assert.ok(scroller.scrollHeight > scroller.height && scroller.scrollTop > 0, "Magnified transcript cannot be scrolled");
      assert.ok(scroller.visibleConversationHeight >= 120, "Magnified conversation remains clipped after scrolling");
      assert.ok(scroller.controlsBottom <= scroller.viewportHeight + 1, "Magnified controls leave the viewport");
      assert.ok(scroller.headingRect.bottom <= scroller.scrollerRect.top + 1, `Magnified heading overlaps conversation: ${JSON.stringify(scroller)}`);
      assert.ok(Math.max(scroller.titleRect.bottom, scroller.descriptionRect.bottom) <= scroller.headingRect.bottom + 1, `Magnified heading clips its text: ${JSON.stringify(scroller)}`);
      assert.ok(Math.max(scroller.titleRect.bottom, scroller.descriptionRect.bottom) <= scroller.scrollerRect.top + 1, `Magnified title/description overlap conversation: ${JSON.stringify(scroller)}`);
      assert.ok(scroller.sidebarRect.bottom <= scroller.mainRect.top + 1, `Magnified subject row overlaps main: ${JSON.stringify(scroller)}`);
      results.push({ width, theme, locale, textMagnification: magnified, zoomLayout, scroller, screenshot: await screenshot(`text-200-percent-${width}-${theme}-${locale}`), audit: await cleanAudit() });
      await click("[data-demo-signup]");
      await waitFor("!!document.querySelector('#auth-confirm-password')");
    }
  }
  assert.deepEqual(errors, [], JSON.stringify(errors));
  const report = { generatedAt: new Date().toISOString(), baseUrl, chromePath, flagEnabled: !disabled, smokeOnly, completeApplicationEntry: "src/main.tsx", paidCalls: 0, errors, deniedNetwork, cancelledLocalInterceptions, results };
  await writeFile(join(outputDir, disabled ? "browser-flag-off-results.json" : smokeOnly ? "browser-smoke-results.json" : "browser-results.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ flagEnabled: !disabled, smokeOnly, combinations: widths.length * themes.length * locales.length, resultRows: results.length, errors, deniedNetwork }, null, 2));
} catch (error) {
  await writeFile(join(outputDir, "browser-last-failure.json"), JSON.stringify({ generatedAt: new Date().toISOString(), error: String(error), errors, deniedNetwork, completedRows: results.length }, null, 2) + "\n");
  throw error;
} finally {
  ws?.close();
  if (chrome.exitCode === null && chrome.signalCode === null) {
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => chrome.kill("SIGKILL"), 1500);
      chrome.once("exit", () => { clearTimeout(timer); resolve(); });
      chrome.kill("SIGTERM");
    });
  }
  chrome.stderr.destroy(); chrome.unref();
  // Chromium helper processes can finish writing just after the parent exits.
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
// Native CDP sockets may otherwise hold Node after successful cleanup.
process.exit(0);
