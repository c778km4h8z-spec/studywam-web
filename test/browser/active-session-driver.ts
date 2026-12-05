import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Browser-level layout proof for Active Session. Synthetic data only; no account or provider call.
const profile = await mkdtemp(join(tmpdir(), "studywam-p21-active-layout-chrome-"));
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
  "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let ws: WebSocket | undefined;

try {
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chrome startup timeout")), 15_000);
    let stderr = "";
    chrome.stderr.on("data", (data) => {
      stderr += String(data);
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once("error", reject);
    chrome.once("exit", (code) => { clearTimeout(timer); reject(new Error(`Chrome exited ${code}`)); });
  });
  ws = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    ws!.addEventListener("open", () => resolve(), { once: true });
    ws!.addEventListener("error", reject, { once: true });
  });

  let id = 0;
  const pending = new Map<number, { resolve: (result: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const exceptions: string[] = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.method === "Runtime.exceptionThrown") exceptions.push(JSON.stringify(message.params.exceptionDetails));
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer);
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(JSON.stringify(message.error)));
    else handler.resolve(message.result);
  });

  function send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> {
    const callId = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(callId);
        reject(new Error(`CDP timeout: ${method}`));
      }, 10_000);
      pending.set(callId, { resolve, reject, timer });
      ws!.send(JSON.stringify({ id: callId, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId);
  await cdp("Page.enable");
  await cdp("Runtime.enable");

  async function evaluate(expression: string): Promise<any> {
    const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }

  const waitFor = async (expression: string) => {
    const end = Date.now() + 10_000;
    while (Date.now() < end) {
      if (await evaluate(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw new Error(`DOM timeout: ${expression}`);
  };

  const results: Record<string, unknown>[] = [];
  for (const viewport of [
    { name: "desktop", width: 1280, height: 844, mobile: false },
    { name: "desktop-wide", width: 1600, height: 844, mobile: false },
    { name: "ipad", width: 834, height: 844, mobile: true },
    { name: "ipad-landscape", width: 1194, height: 834, mobile: true },
    { name: "iphone", width: 390, height: 844, mobile: true },
  ]) {
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: viewport.mobile,
    });
    await cdp("Page.navigate", { url: `http://127.0.0.1:5199/test/browser/active-session.html?theme=day&viewport=${viewport.name}` });
    await waitFor("!!document.querySelector('.msc-solve-page.is-active .msc-conversation-scroll')");
    await evaluate("document.fonts.ready.then(() => true)");
    await new Promise((resolve) => setTimeout(resolve, 200));

    const initial = await evaluate(`(() => {
      const app = document.querySelector('.msc-app');
      const page = document.querySelector('.msc-solve-page.is-active');
      const surface = page?.querySelector('.msc-conversation-column');
      const scroll = page?.querySelector('.msc-conversation-scroll');
      const composer = page?.querySelector('.msc-chat-composer');
      const header = page?.querySelector('.msc-session-header');
      const globalHeader = app?.querySelector('.msc-header');
      const dock = app?.querySelector('.msc-tabs');
      const anchors = scroll ? [...scroll.querySelectorAll('[data-anchor-id]')] : [];
      const last = anchors.at(-1);
      const cr = composer?.getBoundingClientRect();
      const lr = last?.getBoundingClientRect();
      const sr = scroll?.getBoundingClientRect();
      return {
        width: innerWidth,
        height: innerHeight,
        appWidth: app?.getBoundingClientRect().width || 0,
        surfaceWidth: surface?.getBoundingClientRect().width || 0,
        conversationClientWidth: scroll?.clientWidth || 0,
        conversationClientHeight: scroll?.clientHeight || 0,
        conversationScrollHeight: scroll?.scrollHeight || 0,
        conversationScrollTop: scroll?.scrollTop || 0,
        conversationRect: sr ? { left: sr.left, right: sr.right, top: sr.top, bottom: sr.bottom } : null,
        composer: cr ? { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom, width: cr.width, height: cr.height } : null,
        latest: lr ? { top: lr.top, bottom: lr.bottom, visible: lr.bottom > (sr?.top || 0) && lr.top < (sr?.bottom || 0) } : null,
        headerVisible: Boolean(header && getComputedStyle(header).display !== 'none' && header.getBoundingClientRect().height > 0),
        globalHeaderDisplay: globalHeader ? getComputedStyle(globalHeader).display : null,
        dockDisplay: dock ? getComputedStyle(dock).display : null,
        configPresent: Boolean(page?.querySelector('.msc-session-mode-row, .msc-session-secondary-tool, .msc-problem-bar, .msc-home-composer')),
        backLabel: page?.querySelector('.msc-session-back')?.getAttribute('aria-label') || null,
        menuTriggerVisible: Boolean(page?.querySelector('.msc-history-menu-trigger')?.getClientRects().length),
      };
    })()`);

    assert.equal(initial.width, viewport.width);
    assert.ok(initial.conversationClientWidth > 0, JSON.stringify(initial));
    assert.ok(initial.conversationClientHeight > 0, JSON.stringify(initial));
    assert.ok(initial.conversationScrollHeight > initial.conversationClientHeight, JSON.stringify(initial));
    assert.ok(initial.composer && initial.composer.height > 0, JSON.stringify(initial));
    assert.ok(initial.composer.bottom <= viewport.height + 1, JSON.stringify(initial));
    assert.ok(initial.latest?.visible, JSON.stringify(initial));
    assert.equal(initial.headerVisible, true, JSON.stringify(initial));
    assert.equal(initial.globalHeaderDisplay, "none", JSON.stringify(initial));
    assert.equal(initial.configPresent, false, JSON.stringify(initial));
    assert.equal(initial.backLabel, "退出会话", JSON.stringify(initial));
    assert.equal(initial.menuTriggerVisible, true, JSON.stringify(initial));
    if (!viewport.name.startsWith("desktop")) assert.equal(initial.dockDisplay, "none", JSON.stringify(initial));
    if (viewport.name.startsWith("desktop")) {
      assert.ok(initial.surfaceWidth > 880, JSON.stringify(initial));
      assert.ok(initial.composer.width > viewport.width * 0.7, JSON.stringify(initial));
      assert.ok(initial.composer.width <= 1153, JSON.stringify(initial));
    }

    await evaluate("document.querySelector('.msc-history-menu-trigger')?.click(); true");
    await new Promise((resolve) => setTimeout(resolve, 60));
    const menu = await evaluate(`(() => {
      const layer = document.querySelector('.msc-action-menu-extra');
      return { visible: Boolean(layer && getComputedStyle(layer).display !== 'none'), text: layer?.textContent || '' };
    })()`);
    assert.equal(menu.visible, true, JSON.stringify({ stage: "top-right-session-menu", viewport, menu }));
    assert.match(menu.text, /存进书本|记录本次复习结果/);
    assert.match(menu.text, /标记本题完成|直接标记本题完成/);
    await evaluate("document.querySelector('.msc-action-menu-backdrop')?.click(); true");
    await new Promise((resolve) => setTimeout(resolve, 30));

    const beforeBottom = await evaluate(`(() => {
      const s = document.querySelector('.msc-solve-page.is-active .msc-conversation-scroll');
      s.style.scrollBehavior = 'auto';
      s.scrollTop = s.scrollHeight;
      s.dispatchEvent(new Event('scroll'));
      return { scrollTop: s.scrollTop, bottomDistance: s.scrollHeight - s.clientHeight - s.scrollTop };
    })()`);
    // Chrome desktop mode does not model a soft keyboard by shrinking the
    // visual viewport. Temporarily enabling mobile emulation for this phase
    // gives the same resize signal without changing the desktop layout check.
    await cdp("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: 430, deviceScaleFactor: 1, mobile: true });
    await new Promise((resolve) => setTimeout(resolve, 160));
    const keyboardBottom = await evaluate(`(() => {
      const s = document.querySelector('.msc-solve-page.is-active .msc-conversation-scroll');
      const c = document.querySelector('.msc-solve-page.is-active .msc-chat-composer');
      const r = c.getBoundingClientRect();
      return { clientHeight: s.clientHeight, clientWidth: s.clientWidth, scrollHeight: s.scrollHeight,
        scrollTop: s.scrollTop, bottomDistance: s.scrollHeight - s.clientHeight - s.scrollTop,
        composerBottom: r.bottom, composerTop: r.top, composerHeight: r.height };
    })()`);
    assert.ok(keyboardBottom.clientHeight > 0, JSON.stringify({ stage: "keyboard-bottom", viewport, initial, keyboardBottom }));
    assert.ok(keyboardBottom.composerHeight > 0 && keyboardBottom.composerBottom <= 431, JSON.stringify({ stage: "keyboard-composer", viewport, keyboardBottom }));
    assert.ok(430 - keyboardBottom.composerBottom <= 35, JSON.stringify({ stage: "no-phantom-dock-gap", viewport, keyboardBottom }));
    assert.ok(keyboardBottom.bottomDistance <= 24, JSON.stringify({ stage: "keyboard-bottom-anchor", viewport, beforeBottom, keyboardBottom }));

    await cdp("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.mobile });
    await new Promise((resolve) => setTimeout(resolve, 160));
    const closedBottom = await evaluate(`(() => {
      const s = document.querySelector('.msc-solve-page.is-active .msc-conversation-scroll');
      return { clientHeight: s.clientHeight, scrollTop: s.scrollTop,
        bottomDistance: s.scrollHeight - s.clientHeight - s.scrollTop };
    })()`);
    assert.ok(closedBottom.bottomDistance <= 24, JSON.stringify({ stage: "keyboard-close-bottom-anchor", viewport, closedBottom }));

    await evaluate(`(() => {
      const s = document.querySelector('.msc-solve-page.is-active .msc-conversation-scroll');
      s.style.scrollBehavior = 'auto';
      s.scrollTop = Math.max(0, s.scrollHeight * 0.35);
      s.dispatchEvent(new Event('scroll'));
    })()`);
    const beforeHistory = await evaluate(`(() => {
      const s = document.querySelector('.msc-solve-page.is-active .msc-conversation-scroll');
      const row = [...s.querySelectorAll('[data-anchor-id]')].find((candidate) => candidate.getBoundingClientRect().bottom > s.getBoundingClientRect().top);
      return { scrollTop: s.scrollTop, anchorId: row?.getAttribute('data-anchor-id') || null,
        anchorTop: row ? row.getBoundingClientRect().top - s.getBoundingClientRect().top : null };
    })()`);
    await cdp("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: 430, deviceScaleFactor: 1, mobile: true });
    await new Promise((resolve) => setTimeout(resolve, 160));
    const historyAnchorId = JSON.stringify(beforeHistory.anchorId);
    const afterHistoryOpen = await evaluate(`(() => {
      const s = document.querySelector('.msc-solve-page.is-active .msc-conversation-scroll');
      const row = [...s.querySelectorAll('[data-anchor-id]')].find((candidate) => candidate.getAttribute('data-anchor-id') === ${historyAnchorId});
      return { scrollTop: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight,
        bottomDistance: s.scrollHeight - s.clientHeight - s.scrollTop,
        anchorFound: Boolean(row), anchorTop: row ? row.getBoundingClientRect().top - s.getBoundingClientRect().top : null };
    })()`);
    assert.equal(afterHistoryOpen.anchorFound, true, JSON.stringify({ stage: "keyboard-history-anchor-found-open", viewport, beforeHistory, afterHistoryOpen }));
    assert.ok(Math.abs(afterHistoryOpen.scrollTop - beforeHistory.scrollTop) <= 2, JSON.stringify({ stage: "keyboard-history-scroll-open", viewport, beforeHistory, afterHistoryOpen }));
    assert.ok(Math.abs(afterHistoryOpen.anchorTop - beforeHistory.anchorTop) <= 2, JSON.stringify({ stage: "keyboard-history-visible-anchor-open", viewport, beforeHistory, afterHistoryOpen }));
    assert.ok(afterHistoryOpen.bottomDistance > 24, JSON.stringify({ stage: "keyboard-history-not-bottom-open", viewport, beforeHistory, afterHistoryOpen }));

    await cdp("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.mobile });
    await new Promise((resolve) => setTimeout(resolve, 160));
    const afterHistoryClose = await evaluate(`(() => {
      const s = document.querySelector('.msc-solve-page.is-active .msc-conversation-scroll');
      const row = [...s.querySelectorAll('[data-anchor-id]')].find((candidate) => candidate.getAttribute('data-anchor-id') === ${historyAnchorId});
      return { scrollTop: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight,
        bottomDistance: s.scrollHeight - s.clientHeight - s.scrollTop,
        anchorFound: Boolean(row), anchorTop: row ? row.getBoundingClientRect().top - s.getBoundingClientRect().top : null };
    })()`);
    assert.equal(afterHistoryClose.anchorFound, true, JSON.stringify({ stage: "keyboard-history-anchor-found-close", viewport, beforeHistory, afterHistoryClose }));
    assert.ok(Math.abs(afterHistoryClose.scrollTop - beforeHistory.scrollTop) <= 2, JSON.stringify({ stage: "keyboard-history-scroll-close", viewport, beforeHistory, afterHistoryClose }));
    assert.ok(Math.abs(afterHistoryClose.anchorTop - beforeHistory.anchorTop) <= 2, JSON.stringify({ stage: "keyboard-history-visible-anchor-close", viewport, beforeHistory, afterHistoryClose }));
    assert.ok(afterHistoryClose.bottomDistance > 24, JSON.stringify({ stage: "keyboard-history-not-bottom-close", viewport, beforeHistory, afterHistoryClose }));

    // Exercise nonzero WebKit visual viewport panning separately from resize.
    // Inject measured viewport values, then let the real synchronizer publish
    // them. This catches CSS shadowing of inherited viewport variables.
    const panned = await evaluate(`(async () => {
      const vv = window.visualViewport;
      const app = document.querySelector('.msc-app');
      app.style.setProperty('--msc-safe-top', '47px');
      app.style.setProperty('--msc-safe-bottom', '34px');
      Object.defineProperty(vv, 'offsetTop', { configurable: true, value: 120 });
      Object.defineProperty(vv, 'pageTop', { configurable: true, value: 120 });
      Object.defineProperty(vv, 'height', { configurable: true, value: 430 });
      vv.dispatchEvent(new Event('resize'));
      vv.dispatchEvent(new Event('scroll'));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const c = app.querySelector('.msc-composer').getBoundingClientRect();
      const result = { appTop: app.getBoundingClientRect().top, composerBottom: c.bottom,
        headerTop: app.querySelector('.msc-session-header').getBoundingClientRect().top,
        rootHeight: document.getElementById('root').clientHeight };
      app.style.removeProperty('--msc-safe-top');
      app.style.removeProperty('--msc-safe-bottom');
      delete vv.offsetTop; delete vv.pageTop; delete vv.height;
      vv.dispatchEvent(new Event('resize'));
      return result;
    })()`);
    assert.equal(panned.appTop, 120, JSON.stringify({ viewport, panned }));
    assert.equal(panned.rootHeight, 430, JSON.stringify({ viewport, panned }));
    if (!viewport.name.startsWith('desktop')) assert.ok(panned.headerTop >= 167, JSON.stringify({ viewport, panned }));
    assert.ok(panned.composerBottom <= 551 && panned.composerBottom >= 515, JSON.stringify({ viewport, panned }));
    results.push({ viewport: viewport.name, initial, menu, keyboardBottom, closedBottom, beforeHistory, afterHistoryOpen, afterHistoryClose, panned });
  }

  assert.deepEqual(exceptions, [], "Browser exceptions");
  console.log(JSON.stringify({ results }, null, 2));
} finally {
  ws?.close();
  if (chrome.exitCode === null) {
    const exit = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill("SIGTERM");
    await exit;
  }
  await rm(profile, { recursive: true, force: true });
}
