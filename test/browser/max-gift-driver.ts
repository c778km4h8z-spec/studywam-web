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
    await cdp("Page.navigate",{url:`${baseUrl}/mine?theme=${theme}&locale=${locale}&ordinary=1&gift=eligible`});
    await waitFor("!!document.querySelector('.max-gift-dialog .max-gift-section button') && !!document.querySelector('.my-page')");
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"));
    assert.ok(await evaluate("!!document.querySelector('.msc-sidebar,.msc-bottom-nav,.msc-tab')"));
    await waitFor("document.querySelector('.max-gift-dialog').getAnimations().every(a => a.playState === 'finished')");
    const shot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`/tmp/max-gift-${locale}-${width}-${theme}.png`,Buffer.from(shot.data,'base64'));
    await evaluate("document.querySelector('.max-gift-dialog > button').click()");
    await waitFor("!document.querySelector('.max-gift-dialog')");
    await evaluate("document.querySelector('.my-page .max-gift-section').scrollIntoView({block:'center'})");
    const entryShot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`/tmp/max-gift-entry-${locale}-${width}-${theme}.png`,Buffer.from(entryShot.data,'base64'));
    await evaluate("window.fixtureGift.failFirst=true; const b=document.querySelector('.my-page .max-gift-section button');b.click();b.click()");
    await waitFor("!!document.querySelector('.max-gift-dialog')");
    assert.equal(await evaluate("window.fixtureGift.claims"),0);
    await evaluate("{const claimButton=document.querySelector('.max-gift-dialog .max-gift-section button');claimButton.click();claimButton.click()}");
    await waitFor("!!document.querySelector('.max-gift-dialog [role=alert]')");
    assert.equal(await evaluate("window.fixtureGift.claims"),1);
    await evaluate("document.querySelector('.max-gift-dialog .max-gift-section button').click()");
    await waitFor("!!document.querySelector('.my-page .max-gift-section li')");
    assert.equal(await evaluate("window.fixtureGift.claims"),2);
    await waitFor("!!document.querySelector('.max-gift-sketch.is-animated')");
    assert.equal(await evaluate("document.querySelector('.max-gift-dialog h2')"),null);
    await waitFor("!!document.querySelector('.max-gift-dialog h2')");
    assert.ok(await evaluate("!document.querySelector('.max-gift-sketch.is-animated')"));
    await evaluate("document.querySelector('.max-gift-dialog > button').click()");
    const statuses = await evaluate("window.fixtureGift.statuses");
    for (const path of ["/history", "/review", "/"]) {
      await evaluate(`history.pushState({}, '', '${path}');window.dispatchEvent(new PopStateEvent('popstate'))`);
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    assert.equal(await evaluate("window.fixtureGift.statuses"), statuses);
    await evaluate("history.pushState({}, '', '/mine');window.dispatchEvent(new PopStateEvent('popstate'))");
    await waitFor(`window.fixtureGift.statuses === ${statuses + 1}`);
    await evaluate("history.pushState({}, '', '/subscription?order=qa-payment-order');window.dispatchEvent(new PopStateEvent('popstate'))");
    await new Promise(resolve=>setTimeout(resolve,150));
    assert.equal(await evaluate("window.fixtureGift.statuses"), statuses + 1);
    await evaluate("history.pushState({}, '', '/history');window.dispatchEvent(new PopStateEvent('popstate'))");
    await waitFor(`window.fixtureGift.statuses === ${statuses + 2}`);
    await evaluate("window.dispatchEvent(new Event('focus'))");
    await waitFor(`window.fixtureGift.statuses === ${statuses + 3}`);
    await cdp("Page.navigate",{url:`${baseUrl}/subscription?theme=${theme}&locale=${locale}&ordinary=1&gift=active`});
    await waitFor("!!document.querySelector('.subscription-page [role=note]') && !!document.querySelector('.payment-gate')");
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"));
    await cdp("Page.navigate",{url:`${baseUrl}/settings?theme=${theme}&locale=${locale}&ordinary=1&gift=ineligible`});
    // 注销与后台管理在「设置」页各自的行里打开（2026-10-16 从「我的」拆出）。
    await waitFor("!!document.querySelector('.my-settings .my-link-row')");
    await evaluate("[...document.querySelectorAll('.my-settings .my-link-row')].find(row=>/注销账号|Delete account/.test(row.textContent||'')).click()");
    await waitFor("!!document.querySelector('.my-deletion')");
    assert.ok(await evaluate("!document.querySelector('.max-gift-section')"));
    await cdp("Page.navigate",{url:`${baseUrl}/settings?theme=${theme}&locale=${locale}&gift=ineligible`});
    await waitFor("!!document.querySelector('.my-settings .my-link-row')");
    await evaluate("[...document.querySelectorAll('.my-settings .my-link-row')].find(row=>/后台管理|Admin/.test(row.textContent||'')).click()");
    await waitFor("!!document.querySelector('.my-admin-zone input[aria-label*=Max]:not(:disabled)')");
    await evaluate("document.querySelector('.my-admin-zone input[aria-label*=Max]').click()");
    await waitFor("!document.querySelector('.my-admin-zone input[aria-label*=Max]').checked && !document.querySelector('.my-admin-zone input[aria-label*=Max]').disabled");
    await evaluate("document.querySelector('.my-admin-zone input[aria-label*=Max]').scrollIntoView({block:'center'})");
    const adminShot=await cdp('Page.captureScreenshot',{format:'png'});await writeFile(`/tmp/max-gift-switch-${locale}-${width}-${theme}.png`,Buffer.from(adminShot.data,'base64'));
    await cdp("Page.navigate",{url:`${baseUrl}/mine?ordinary=1&gift=eligible&theme=${theme}&locale=${locale}`});
    await waitFor("!!document.querySelector('.my-page')");
    await new Promise(resolve=>setTimeout(resolve,200));
    assert.ok(await evaluate("!document.querySelector('.max-gift-section,.max-gift-dialog')"));
    await evaluate("window.fixtureGift.visible=true; localStorage.setItem('qa-gift-visible','true'); window.dispatchEvent(new Event('focus'))");
    await waitFor("!!document.querySelector('.max-gift-dialog')");
    await evaluate("window.fixtureGift.visible=false; window.dispatchEvent(new Event('focus'))");
    await waitFor("!document.querySelector('.max-gift-dialog') && !document.querySelector('.max-gift-section')");
    results.push({locale,width,theme});
  }
  await cdp("Emulation.setEmulatedMedia", {features:[{name:"prefers-reduced-motion",value:"reduce"}]});
  await cdp("Page.navigate",{url:`${baseUrl}/mine?ordinary=1&gift=eligible`});
  await waitFor("!!document.querySelector('.max-gift-dialog .max-gift-section button')");
  await evaluate("document.querySelector('.max-gift-dialog .max-gift-section button').click()");
  await waitFor("window.fixtureGift.status === 'active' && !!document.querySelector('.max-gift-dialog h2')");
  assert.ok(await evaluate("!document.querySelector('.max-gift-sketch.is-animated')"));
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.max-gift-dialog')).animationName"),"none");
  await cdp("Emulation.setEmulatedMedia", {features:[]});
  await cdp("Page.navigate",{url:`${baseUrl}/mine?ordinary=1&gift=busy&giftBlocker=study`});
  await waitFor("!!document.querySelector('.max-gift-blockers')");
  await evaluate("document.querySelector('.my-page .max-gift-actions button').click()");
  await waitFor("!!document.querySelector('.max-gift-dialog .max-gift-blockers li')");
  assert.ok(await evaluate("document.querySelector('.max-gift-dialog .max-gift-actions button').disabled"));
  assert.equal(await evaluate("window.fixtureGift.claims"),0);
  // 不在「我的」页也要自动弹出：打开应用停在做题页时就能看到礼物；之后普通切页不再查询。
  await cdp("Page.navigate",{url:`${baseUrl}/?ordinary=1&gift=eligible`});
  await waitFor("!!document.querySelector('.max-gift-dialog .max-gift-section button') && !document.querySelector('.my-page')");
  await evaluate("document.querySelector('.max-gift-dialog > button').click()");
  const solveStatuses = await evaluate("window.fixtureGift.statuses");
  for (const path of ["/review", "/notebooks", "/"]) {
    await evaluate(`history.pushState({}, '', '${path}');window.dispatchEvent(new PopStateEvent('popstate'))`);
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  assert.equal(await evaluate("window.fixtureGift.statuses"), solveStatuses);
  // 领取成功、庆祝动画结束后，礼物盒保持打开，不跳回关闭。
  await cdp("Page.navigate",{url:`${baseUrl}/?ordinary=1&gift=eligible`});
  await waitFor("!!document.querySelector('.max-gift-dialog .max-gift-section button')");
  await evaluate("document.querySelector('.max-gift-dialog .max-gift-section button').click()");
  await waitFor("!!document.querySelector('.max-gift-dialog .max-gift-sketch.is-opened') && !document.querySelector('.max-gift-sketch.is-animated')");
  assert.notEqual(await evaluate("getComputedStyle(document.querySelector('.max-gift-dialog .max-gift-lid')).transform"), "none");
  await cdp("Page.navigate",{url:`${baseUrl}/mine?ordinary=1&gift=eligible`});
  await waitFor("!!document.querySelector('.max-gift-dialog .max-gift-section button') && !!document.querySelector('.my-page')");
  await evaluate("document.querySelector('.max-gift-dialog .max-gift-section button').click(); window.switchFixtureOwner('other-owner')");
  await waitFor("!!document.querySelector('.my-deletion') && !document.querySelector('.max-gift-dialog')");
  await new Promise(resolve=>setTimeout(resolve,250));
  assert.ok(await evaluate("!document.querySelector('.max-gift-section')"));
  assert.deepEqual(errors,[]);console.log(JSON.stringify(results,null,2));
} finally { ws?.close();chrome.kill('SIGTERM');await new Promise(resolve=>setTimeout(resolve,300));await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300}); }
