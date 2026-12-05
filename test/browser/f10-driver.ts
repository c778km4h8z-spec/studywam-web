// Run both f10-app-server variants first, then:
// node --experimental-strip-types test/browser/f10-driver.ts
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type CdpResult = Record<string, any>;
const enabledUrl = process.env.F10_BROWSER_URL || "http://127.0.0.1:5198";
const disabledUrl = process.env.F10_DISABLED_URL || "http://127.0.0.1:5199";
for (const base of [enabledUrl, disabledUrl]) {
  const url = new URL(base);
  if (url.hostname !== "127.0.0.1" || !["5198", "5199"].includes(url.port)) throw new Error("Isolated F10 origins required");
}
const output = "docs/verification/t2";
const extrasOnly = process.env.F10_EXTRAS_ONLY === "true";
const prefix = "studywam-account-v1:f10-local-acceptance:";
const active = "document.querySelector('.msc-motion-row:not(.is-leaving) .msc-review-player')";
const profile = await mkdtemp(join(tmpdir(), "studywam-f10-chrome-"));
const chrome = spawn(process.env.STUDYWAM_CHROME || "/usr/bin/chromium", [
  "--no-sandbox", "--disable-dev-shm-usage", "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let ws: WebSocket | undefined;
const errors: string[] = [];
const externalRequests: string[] = [];
const interceptionCancellations: string[] = [];
const checks: Record<string, unknown>[] = [];
const screenshots: string[] = [];
let failed: string | undefined;
try {
  await mkdir(output, { recursive: true });
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chrome startup timeout")), 15_000);
    let stderr = "";
    chrome.stderr.on("data", data => {
      stderr += String(data);
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once("error", reject);
    chrome.once("exit", code => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}`)); });
  });
  ws = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    ws!.addEventListener("open", () => resolve(), { once: true });
    ws!.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const pending = new Map<number, { resolve: (value: CdpResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  function send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<CdpResult> {
    const callId = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(callId); reject(new Error(`CDP timeout: ${method}`)); }, 15_000);
      pending.set(callId, { resolve, reject, timer });
      ws!.send(JSON.stringify({ id: callId, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  ws.addEventListener("message", event => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(message.params.exceptionDetails));
    if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") errors.push(JSON.stringify(message.params));
    if (message.method === "Fetch.requestPaused") {
      const requestUrl = new URL(message.params.request.url);
      const permitted = requestUrl.hostname === "127.0.0.1" && ["5198", "5199"].includes(requestUrl.port);
      if (!permitted) externalRequests.push(requestUrl.href);
      void send(permitted ? "Fetch.continueRequest" : "Fetch.failRequest", {
        requestId: message.params.requestId, ...(permitted ? {} : { errorReason: "BlockedByClient" }),
      }, message.sessionId).catch(error => {
        // A navigation can cancel a local font/module request before Chrome receives its continuation.
        // Record that CDP race separately; all application exceptions and external requests still fail.
        if (permitted && String(error).includes('"message":"Invalid InterceptionId."')) interceptionCancellations.push(requestUrl.href);
        else errors.push(String(error));
      });
    }
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer);
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(JSON.stringify(message.error))); else handler.resolve(message.result);
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId);
  await cdp("Page.enable");
  await cdp("Runtime.enable");
  await cdp("Network.enable");
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  const evaluate = async (expression: string): Promise<any> => {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitFor = async (expression: string) => {
    const end = Date.now() + 15_000;
    while (Date.now() < end) {
      if (await evaluate(`Boolean(${expression})`)) return;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    throw new Error(`DOM timeout: ${expression}\n${await evaluate("JSON.stringify({focus:document.activeElement?.className,role:document.activeElement?.getAttribute('role'),label:document.activeElement?.getAttribute('aria-label')})")}\n${await evaluate("document.body.innerText")}\n${JSON.stringify(errors)}`);
  };
  const settle = () => evaluate("Promise.all(document.getAnimations().map(animation=>animation.finished.catch(()=>{}))).then(()=>true)");
  const painted = () => evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
  const click = (selector: string, scope = active) => evaluate(`(()=>{const button=(${scope})?.querySelector(${JSON.stringify(selector)});if(!button)throw new Error('Missing button: '+${JSON.stringify(selector)});button.click();})()`);
  const cards = () => evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(prefix + "flashcards")}))`);
  let seed = 0;
  const prepare = async (scenario = "cards", locale = "en", theme = "day", width = 390, enabled = true) => {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: width === 390 ? 1280 : 1000, deviceScaleFactor: 1, mobile: false });
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: width === 390, maxTouchPoints: 1 });
    await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    await cdp("Page.navigate", { url: `${enabled ? enabledUrl : disabledUrl}/review?scenario=${scenario}&locale=${locale}&theme=${theme}&seed=${++seed}` });
    await waitFor("!!document.querySelector('.msc-review-start button')");
    assert.equal(await evaluate("document.documentElement.lang"), locale === "zh" ? "zh-CN" : "en");
    await click(".msc-review-start button", "document");
    await waitFor(scenario === "mixed" ? "!!document.querySelector('.msc-redo-preparation')" : `${active}?.querySelector('.msc-review-card-front')`);
    await settle();
  };
  const shot = async (name: string) => {
    await settle();
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"), "Horizontal overflow");
    assert.ok(await evaluate("!!document.querySelector('nav')"), "Full app navigation required");
    const { data } = await cdp("Page.captureScreenshot", { format: "png" });
    const path = `${output}/${name}.png`;
    await writeFile(path, Buffer.from(data, "base64"));
    screenshots.push(path);
  };
  const key = async (value: string) => {
    const event = { key: value, code: value, windowsVirtualKeyCode: value === "Escape" ? 27 : value === "Tab" ? 9 : 0 };
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...event });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  };
  const reveal = async () => {
    await click(".msc-review-card-reveal");
    await waitFor(`${active}?.querySelector('.msc-review-card-back')`);
  };
  const touch = async (dx: number, dy: number) => {
    await evaluate(`(${active}).querySelector('.msc-review-recall-surface').scrollIntoView({block:'center'})`);
    const point = await evaluate(`(()=>{const rect=(${active}).querySelector('.msc-review-card-front').getBoundingClientRect();return {x:rect.left+rect.width/2,y:Math.max(80,Math.min(innerHeight-240,rect.top+Math.min(35,rect.height/2)))};})()`);
    await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    for (let step = 1; step <= 4; step += 1) {
      await cdp("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point.x + dx * step / 4, y: point.y + dy * step / 4 }] });
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const expectGrade = async (before: Record<string, unknown>, after: Record<string, unknown>, quality: number) => {
    const expected = await evaluate(`(async()=>{const {sm2Update}=await import('/src/study/sm2.ts');return sm2Update(${JSON.stringify(before)},${quality});})()`);
    for (const key of ["easiness", "repetition", "interval"]) assert.equal(after[key], expected[key], `${quality}: ${key}`);
    assert.equal(after.reviewCount, Number(before.reviewCount) + 1);
    assert.equal(after.sourceEntryId, before.sourceEntryId);
    assert.equal(after.back, before.back);
  };

  // Eight actual application layouts; all three screenshots retain the navigation shell.
  if (!extrasOnly) {
  for (const width of [1280, 390]) for (const theme of ["day", "night"]) for (const locale of ["zh", "en"]) {
    await prepare("cards", locale, theme, width);
    const before = await cards();
    assert.ok(await evaluate(`!!(${active}?.querySelector('.msc-review-recall-card'))`));
    assert.equal(await evaluate(`!!(${active}?.querySelector('.msc-review-card-back'))`), false);
    assert.equal(await evaluate(`(${active}).querySelectorAll('[data-review-choice]').length`), 0);
    assert.ok(await evaluate(`(${active}).querySelector('.msc-review-reason').innerText.length>20`));
    await shot(`${width}-${theme}-${locale}-recall`);
    await reveal();
    assert.equal(await evaluate(`(${active}).querySelectorAll('[data-review-choice]').length`), 2);
    await shot(`${width}-${theme}-${locale}-reveal`);
    await click(".msc-review-card-source");
    await waitFor("!!document.querySelector('.msc-review-source-target')");
    const sourceTarget = await evaluate(`(()=>{const target=document.querySelector('.msc-review-source-target');const scroll=document.querySelector('.msc-review-source-scroll');const a=target.getBoundingClientRect(),b=scroll.getBoundingClientRect();return {id:target.getAttribute('data-review-source-message-id'),text:target.innerText,visible:a.top>=b.top-1&&a.top<b.bottom,scrollTop:scroll.scrollTop};})()`);
    assert.equal(sourceTarget.id, "msg-1790812800000-stuck");
    assert.ok(sourceTarget.visible, "Source target must be visible inside the transcript");
    assert.match(sourceTarget.text, locale === "zh" ? /得到 2/ : /got 2/);
    await shot(`${width}-${theme}-${locale}-source`);
    await click("header button", "document.querySelector('.msc-review-source-dialog')");
    await waitFor("!document.querySelector('.msc-review-source-dialog')");
    assert.ok(await evaluate(`!!(${active}?.querySelector('.msc-review-card-back'))`), "Closing source preserves revealed card");
    assert.deepEqual(await cards(), before, "Read-only source does not modify review storage");
    await evaluate(`{const button=(${active}).querySelector('[data-review-choice=know]');button.click();button.click();}`);
    await waitFor(`${active}?.querySelector('.msc-review-card-front')?.innerText.includes(${JSON.stringify(locale === "zh" ? "约分需要" : "What condition")})`);
    await settle();
    const afterKnow = await cards();
    await expectGrade(before[0], afterKnow[0], 3);
    assert.deepEqual(afterKnow[1], before[1], "Duplicate scoring cannot advance or grade the following card");
    assert.equal(await evaluate(`!!(${active}?.querySelector('.msc-review-card-back'))`), false);
    await reveal();
    await click("[data-review-choice=again]");
    await waitFor("!!document.querySelector('.msc-review-complete')");
    const afterAgain = await cards();
    await expectGrade(before[1], afterAgain[1], 0);
    checks.push({ case: "matrix", width, theme, locale, sourceTarget, twoChoices: true, duplicateProtected: true, grades: [3, 0], complete: true });
    console.log(`PASS ${width} ${theme} ${locale}`);
  }

  // Native touch events exercise the browser's pan-y/pointer-cancel behavior.
  await prepare();
  const beforeTouch = await cards();
  await touch(120, 0);
  assert.deepEqual(await cards(), beforeTouch, "Swiping an unrevealed card cannot score it");
  assert.equal(await evaluate(`!!(${active}?.querySelector('.msc-review-card-back'))`), false);
  await reveal();
  await touch(0, -110);
  assert.deepEqual(await cards(), beforeTouch, "Vertical reading cannot grade a card");
  await touch(120, 0);
  await waitFor(`JSON.parse(localStorage.getItem(${JSON.stringify(prefix + "flashcards")}))[0].reviewCount===3`);
  await waitFor(`${active}?.querySelector('.msc-review-card-reveal')`);
  await settle();
  await reveal();
  await touch(-120, 0);
  await waitFor("!!document.querySelector('.msc-review-complete')");
  const afterTouch = await cards();
  await expectGrade(beforeTouch[0], afterTouch[0], 3);
  await expectGrade(beforeTouch[1], afterTouch[1], 0);
  checks.push({ case: "native-touch", unrevealedProtected: true, verticalProtected: true, right: 3, left: 0 });

  await prepare("single");
  await reveal();
  const beforeFailure = await cards();
  await evaluate(`(()=>{window.__f10StorageSet=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key===${JSON.stringify(prefix + "flashcards")})throw new DOMException('Synthetic quota failure','QuotaExceededError');return window.__f10StorageSet.call(this,key,value);};})()`);
  await click("[data-review-choice=know]");
  await waitFor(`${active}?.querySelector('[role=alert]')`);
  assert.deepEqual(await cards(), beforeFailure);
  assert.ok(await evaluate(`!!(${active}?.querySelector('.msc-review-card-back'))`));
  await evaluate("Storage.prototype.setItem=window.__f10StorageSet");
  await click("[data-review-choice=know]");
  await waitFor("!!document.querySelector('.msc-review-complete')");
  await expectGrade(beforeFailure[0], (await cards())[0], 3);
  checks.push({ case: "storage-failure", unchangedOnFailure: true, sameCardRevealed: true, retrySavedOnce: true });

  await prepare("single", "en", "night");
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await reveal();
  const reducedAnimations = await evaluate("document.getAnimations().map(animation=>({name:animation.animationName,playState:animation.playState}))");
  assert.deepEqual(reducedAnimations, []);
  await shot("390-night-en-reduced-motion");
  await click("[data-review-choice=again]");
  await waitFor("!!document.querySelector('.msc-review-complete')");
  assert.equal(await evaluate("document.getAnimations().length"), 0);
  checks.push({ case: "reduced-motion", revealAnimations: 0, completionAnimations: 0 });

  for (const scenario of ["missing-source", "missing-target", "unlinked"]) {
    await prepare(scenario);
    await reveal();
    const before = await cards();
    await click(".msc-review-card-source");
    await waitFor("!!document.querySelector('.msc-review-source-dialog[role=dialog]')");
    const status = await evaluate("document.querySelector('.msc-review-source-status').innerText");
    assert.match(status, scenario === "missing-source" ? /deleted|isn't saved/ : scenario === "missing-target" ? /no longer/ : /no saved/);
    assert.equal(await evaluate("!!document.querySelector('.msc-review-source-target')"), false);
    await shot(`390-day-en-${scenario}`);
    await click("header button", "document.querySelector('.msc-review-source-dialog')");
    await waitFor("!document.querySelector('.msc-review-source-dialog')");
    assert.ok(await evaluate(`!!(${active}?.querySelector('.msc-review-card-back'))`));
    assert.deepEqual(await cards(), before);
    checks.push({ case: scenario, status, sourceClosePreserved: true });
  }

  // Existing wrong-book Redo preparation is retained; intentionally never click its model start button.
  await prepare("mixed");
  assert.ok(await evaluate("!!document.querySelector('#redo-recall') && !!document.querySelector('.msc-review-session-bar')"));
  await evaluate("(()=>{const input=document.querySelector('#redo-recall');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'I need to cancel a common factor.');input.dispatchEvent(new Event('input',{bubbles:true}));})()");
  await click("button", "document.querySelector('.msc-review-session-bar')");
  await waitFor("!!document.querySelector('.msc-review-paused')");
  await click("button", "document.querySelector('.msc-review-paused')");
  await waitFor("!!document.querySelector('#redo-recall')");
  assert.equal(await evaluate("document.querySelector('#redo-recall').value"), "I need to cancel a common factor.");
  await shot("390-day-en-redo-preserved");
  await evaluate("document.querySelectorAll('.msc-review-session-bar button')[1].click()");
  await waitFor(`${active}?.querySelector('.msc-review-recall-card')`);
  assert.equal(await evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(prefix + "error-log")}))[0].reviewCount`), 0);
  checks.push({ case: "existing-redo", preparation: true, pauseResumeDraft: true, skippedWithoutScore: true, modelCalls: 0 });
  }

  await prepare("images", "en", "night");
  await reveal();
  const beforeImage = await cards();
  const fixtureImage = await evaluate("(async()=>{const {getWrongBookImage}=await import('/src/localStudyStorage.ts');const image=await getWrongBookImage('f10-local-acceptance','f10-synthetic-image');return {exists:!!image,blob:image?.blob instanceof Blob,size:image?.blob?.size};})()");
  assert.ok(fixtureImage.exists && fixtureImage.blob && fixtureImage.size > 0, "The synthetic PNG must actually be saved in account-scoped IndexedDB");
  await evaluate(`{const button=(${active}).querySelector('.msc-review-card-source');button.focus();button.click();}`);
  await waitFor("!!document.querySelector('.msc-review-source-target .msc-image-viewer-trigger img')?.naturalWidth");
  await waitFor("Array.from(document.querySelectorAll('.msc-review-source-scroll img')).length>=2 && Array.from(document.querySelectorAll('.msc-review-source-scroll img')).every(image=>image.naturalWidth===420)");
  await painted();
  const imageSourceTarget = await evaluate("(()=>{const target=document.querySelector('.msc-review-source-target');const root=document.querySelector('.msc-review-source-scroll');const a=target.getBoundingClientRect(),b=root.getBoundingClientRect();return {id:target.getAttribute('data-review-source-message-id'),top:a.top,scrollTop:b.top,bottom:b.bottom,images:root.querySelectorAll('img').length};})()");
  assert.equal(imageSourceTarget.id, "msg-1790812800000-stuck");
  assert.ok(imageSourceTarget.top >= imageSourceTarget.scrollTop - 1 && imageSourceTarget.top < imageSourceTarget.bottom, "Source target stays visible after an earlier image changes layout");
  await evaluate("{const button=document.querySelector('.msc-review-source-target .msc-image-viewer-trigger');button.focus();button.click();}");
  await waitFor("!!document.querySelector('.msc-image-lightbox [role=dialog]')");
  await settle();
  const imageSize = await evaluate("(()=>{const image=document.querySelector('.msc-image-lightbox-image');return {width:image.naturalWidth,height:image.naturalHeight};})()");
  assert.deepEqual(imageSize, { width: 420, height: 180 });
  await waitFor("document.activeElement?.classList.contains('msc-image-lightbox-close')");
  await shot("390-night-en-source-image");
  await click(".msc-image-lightbox-close", "document");
  await waitFor("!document.querySelector('.msc-image-lightbox')");
  await waitFor("document.activeElement?.classList.contains('msc-image-viewer-trigger')");
  assert.ok(await evaluate("!!document.querySelector('.msc-review-source-dialog')"));
  await evaluate("document.querySelector('.msc-review-source-target .msc-image-viewer-trigger').click()");
  await waitFor("!!document.querySelector('.msc-image-lightbox [role=dialog]')");
  await key("Escape");
  await waitFor("!document.querySelector('.msc-image-lightbox')");
  assert.ok(await evaluate("!!document.querySelector('.msc-review-source-dialog')"), "Escape closes image before its source dialog");
  await key("Escape");
  await waitFor("!document.querySelector('.msc-review-source-dialog')");
  await waitFor("document.activeElement?.classList.contains('msc-review-card-source')");
  assert.ok(await evaluate(`!!(${active}?.querySelector('.msc-review-card-back'))`));
  assert.deepEqual(await cards(), beforeImage);
  checks.push({ case: "source-image", fixtureImage, imageSourceTarget, imageSize, closeRestoresImageTrigger: true, escapeClosesImageOnly: true, sourceCloseRestoresCardTrigger: true, reviewUnchanged: true });

  // A realistic short phone viewport must allow reading the card and reaching both grading buttons.
  await prepare("single", "en", "night");
  await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await painted();
  await reveal();
  await settle();
  await painted();
  await evaluate(`(${active}).querySelector('.msc-review-binary-actions').scrollIntoView({block:'center',behavior:'instant'})`);
  await settle();
  const buttonBounds = await evaluate(`Array.from((${active}).querySelectorAll('[data-review-choice]')).map(button=>{const rect=button.getBoundingClientRect();return {choice:button.dataset.reviewChoice,top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right,width:rect.width,height:rect.height};})`);
  for (const rect of buttonBounds) assert.ok(rect.top >= 0 && rect.bottom <= 844 && rect.left >= 0 && rect.right <= 390 && rect.height >= 44, `Phone grading buttons must be visible and large enough after reading: ${JSON.stringify(rect)}`);
  await shot("390x844-night-en-buttons");
  const phoneKnow = buttonBounds.find((rect: { choice: string }) => rect.choice === "know");
  const phonePoint = { x: (phoneKnow.left + phoneKnow.right) / 2, y: (phoneKnow.top + phoneKnow.bottom) / 2 };
  await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [phonePoint] });
  await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await waitFor("!!document.querySelector('.msc-review-complete')");
  checks.push({ case: "phone-844", buttonBounds, keyboardlessButtonsReachable: true });

  await prepare("single", "en", "day", 1280);
  await evaluate(`(async()=>{const prefix=${JSON.stringify(prefix)};const values=JSON.parse(localStorage.getItem(prefix+'flashcards'));values[0].front='Recall the complete cancellation rule. '+('A common factor must multiply the whole numerator and denominator. '.repeat(12))+'END OF LONG QUESTION';values[0].back='Only common factors can be cancelled. '+('Terms separated by addition cannot be cancelled independently. '.repeat(14))+'END OF LONG ANSWER';localStorage.setItem(prefix+'flashcards',JSON.stringify(values));const {clearReviewCheckpoint}=await import('/src/review/reviewCheckpoint.ts');await clearReviewCheckpoint('f10-local-acceptance');})()`);
  await cdp("Page.reload");
  await waitFor("!!document.querySelector('.msc-review-start button')");
  // A 1280×1000 desktop at 200% has a 640×500 CSS viewport and a 2× pixel scale.
  // CSS zoom alone would incorrectly leave visualViewport.height (used by the app shell) unscaled.
  await cdp("Emulation.setDeviceMetricsOverride", { width: 640, height: 500, deviceScaleFactor: 2, mobile: false });
  await painted();
  await click(".msc-review-start button", "document");
  await waitFor(`${active}?.querySelector('.msc-review-card-reveal')`);
  assert.ok(await evaluate(`(${active}).querySelector('.msc-review-card-front').innerText.includes('END OF LONG QUESTION')`));
  await reveal();
  assert.ok(await evaluate(`(${active}).querySelector('.msc-review-card-back').innerText.includes('END OF LONG ANSWER')`));
  await settle();
  await painted();
  await evaluate(`(${active}).querySelector('.msc-review-binary-actions').scrollIntoView({block:'center',behavior:'instant'})`);
  const zoomButton = await evaluate(`(()=>{const rect=(${active}).querySelector('[data-review-choice=again]').getBoundingClientRect();return {top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right};})()`);
  assert.ok(zoomButton.top >= 0 && zoomButton.bottom <= 500 && zoomButton.left >= 0 && zoomButton.right <= 640, `Zoomed grading button must be reachable: ${JSON.stringify(zoomButton)}`);
  await shot("1280-day-en-long-text-200pct");
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: (zoomButton.left + zoomButton.right) / 2, y: (zoomButton.top + zoomButton.bottom) / 2, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: (zoomButton.left + zoomButton.right) / 2, y: (zoomButton.top + zoomButton.bottom) / 2, button: "left", clickCount: 1 });
  await waitFor("!!document.querySelector('.msc-review-complete')");
  checks.push({ case: "long-text-200-percent", cssViewport: { width: 640, height: 500, deviceScaleFactor: 2 }, completeFrontAndBack: true, noHorizontalOverflow: true, zoomButton, choicesUsable: true });

  if (!extrasOnly) for (const [quality, selector] of [[5, ".msc-review-score-actions .msc-btn-blue"], [3, ".msc-review-score-actions .msc-btn-ghost:not(.msc-btn-blue)"], [0, ".msc-review-score-actions .msc-btn-red"]] as const) {
    await prepare("single", "en", "day", 390, false);
    assert.equal(await evaluate(`!!(${active}?.querySelector('.msc-review-recall-card'))`), false);
    const before = (await cards())[0];
    await click(".msc-review-score-actions .msc-btn-primary");
    await waitFor(`${active}?.querySelector('.msc-review-card-back')`);
    assert.equal(await evaluate(`(${active}).querySelectorAll('.msc-review-score-actions .msc-btn-blue,.msc-review-score-actions .msc-btn-red').length`), 2);
    if (quality === 5) await shot("390-day-en-feature-disabled");
    if (quality === 3) {
      // The legacy Explain action is also a ghost button; choose the last plain ghost grading action.
      await evaluate(`(()=>{const choices=(${active}).querySelectorAll('.msc-review-score-actions .msc-btn-ghost');choices[choices.length-1].click();})()`);
    } else await click(selector);
    await waitFor("!!document.querySelector('.msc-review-complete')");
    await expectGrade(before, (await cards())[0], quality);
    checks.push({ case: "feature-disabled", quality, oldInterface: true, originalSm2: true });
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);
} catch (error) {
  failed = error instanceof Error ? error.stack || error.message : String(error);
  console.error(failed);
  process.exitCode = 1;
} finally {
  await mkdir(output, { recursive: true });
  await writeFile(`${output}/${extrasOnly ? "browser-extras-results" : "browser-results"}.json`, JSON.stringify({ result: failed ? "failed" : "passed", checks, screenshots, errors, externalRequests, interceptionCancellations, ...(failed ? { failed } : {}) }, null, 2) + "\n");
  ws?.close();
  chrome.kill("SIGTERM");
  await new Promise(resolve => setTimeout(resolve, 300));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
