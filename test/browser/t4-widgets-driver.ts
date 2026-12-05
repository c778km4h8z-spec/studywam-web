import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { widgetDigest } from '../../cloudflare/api/mcp/widgets.generated.ts';

const baseUrl = process.env.T4_BROWSER_URL || 'http://127.0.0.1:5197';
assert.equal(baseUrl, 'http://127.0.0.1:5197', 'Acceptance must use the dedicated local fixture origin');
const output = 'docs/verification/t4';
await mkdir(output, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'studywam-t4-chrome-'));
const chrome = spawn(process.env.STUDYWAM_CHROME || '/usr/bin/chromium', [
  '--no-sandbox', '--disable-dev-shm-usage', '--headless=new', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let ws: WebSocket | undefined;
const assertions: Record<string, unknown>[] = [];
const screenshots: string[] = [];
const blockedRequests: string[] = [];
const runtimeErrors: string[] = [];
let succeeded = false;
let failureMessage: string | undefined;
try {
  const endpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chromium startup timeout')), 15_000);
    let stderr = '';
    chrome.stderr.on('data', data => {
      stderr += String(data);
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    chrome.once('error', reject);
    chrome.once('exit', code => { clearTimeout(timer); reject(new Error(`Chromium exited ${code}`)); });
  });
  ws = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    ws!.addEventListener('open', () => resolve(), { once: true });
    ws!.addEventListener('error', reject, { once: true });
  });
  let sequence = 0;
  const pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const contexts = new Map<string, { id: number; session?: string }>();
  const childTargets = new Map<string, string>();
  let sessionId: string | undefined;
  const send = (method: string, params: Record<string, unknown> = {}, session?: string): Promise<any> => {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15_000);
      pending.set(id, { resolve, reject, timer });
      ws!.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
    });
  };
  const cdp = (method: string, params: Record<string, unknown> = {}) => send(method, params, sessionId);
  ws.addEventListener('message', event => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Runtime.executionContextCreated' && message.params.context.auxData?.isDefault) {
      contexts.set(message.params.context.auxData.frameId, { id: message.params.context.id, session: message.sessionId });
    }
    if (message.method === 'Runtime.executionContextDestroyed') {
      for (const [frame, context] of contexts) if (context.id === message.params.executionContextId && context.session === message.sessionId) contexts.delete(frame);
    }
    if (message.method === 'Runtime.executionContextsCleared') {
      for (const [frame, context] of contexts) if (context.session === message.sessionId) contexts.delete(frame);
    }
    if (message.method === 'Target.attachedToTarget') {
      const childSession = message.params.sessionId;
      if (message.params.targetInfo.type === 'iframe') childTargets.set(message.params.targetInfo.targetId, childSession);
      // Resume only after interception exists: no child script gets an unguarded first request.
      void (async () => {
        await send('Runtime.enable', {}, childSession);
        await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, childSession);
        await send('Runtime.runIfWaitingForDebugger', {}, childSession);
      })().catch(error => runtimeErrors.push(String(error)));
    }
    if (message.method === 'Target.detachedFromTarget') {
      for (const [targetId, targetSession] of childTargets) if (targetSession === message.params.sessionId) childTargets.delete(targetId);
    }
    if (message.method === 'Runtime.exceptionThrown') runtimeErrors.push(JSON.stringify(message.params.exceptionDetails));
    if (message.method === 'Fetch.requestPaused') {
      const request = message.params;
      const url = new URL(request.request.url);
      const liveTransport = /^(?:\/api(?:\/|$)|\/mcp(?:\/|$)|\/oauth(?:\/|$)|\/\.netlify\/functions(?:\/|$))/.test(url.pathname);
      const local = url.origin === baseUrl && !liveTransport;
      if (!local) blockedRequests.push(url.href);
      void send(local ? 'Fetch.continueRequest' : 'Fetch.failRequest', local ? { requestId: request.requestId } : { requestId: request.requestId, errorReason: 'BlockedByClient' }, message.sessionId)
        .catch(error => runtimeErrors.push(String(error)));
    }
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer); pending.delete(message.id);
    if (message.error) handler.reject(new Error(JSON.stringify(message.error)));
    else handler.resolve(message.result);
  });
  const target = await send('Target.createTarget', { url: 'about:blank' });
  const attached = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  sessionId = attached.sessionId;
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  const evaluate = async (expression: string, contextId?: number, targetSession?: string): Promise<any> => {
    const value = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}) }, targetSession || sessionId);
    if (value.exceptionDetails) throw new Error(JSON.stringify(value.exceptionDetails));
    return value.result.value;
  };
  let widgetContext = 0;
  let widgetSession: string | undefined;
  let reducedMotion = false;
  let cpuRate = 1;
  const widget = (expression: string) => evaluate(expression, widgetContext, widgetSession);
  const waitFor = async (expression: string, child = false): Promise<void> => {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (await (child ? widget(expression) : evaluate(expression))) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error(`DOM timeout: ${expression}\n${await (child ? widget('document.body.innerText') : evaluate('document.body.innerText'))}\n${JSON.stringify(await evaluate('({active:document.activeElement?.tagName,calls:window.t4Fixture?.calls})'))}\n${child ? JSON.stringify(await widget('({active:document.activeElement?.tagName,testid:document.activeElement?.dataset?.testid,hasFocus:document.hasFocus()})')) : ''}`);
  };
  const settleSize = async (): Promise<void> => {
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      const natural = await widget("Math.ceil(document.querySelector('#root > div').getBoundingClientRect().height)");
      const actual = await evaluate("document.querySelector('#t4-widget-frame').clientHeight");
      if (Math.abs(natural - actual) <= 1) {
        await widget('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Host did not apply widget size notification: ${await widget("({natural:document.querySelector('#root > div').getBoundingClientRect().height,scrollHeight:document.documentElement.scrollHeight})")} / ${await evaluate("document.querySelector('#t4-widget-frame').clientHeight")}`);
  };
  const navigate = async (query: string, standalone = false): Promise<void> => {
    await cdp('Page.navigate', { url: `${baseUrl}/${standalone ? '__t4-host' : ''}?${query}` });
    await waitFor("!!document.querySelector('#t4-widget-frame') && !!window.t4Fixture");
    const deadline = Date.now() + 20_000;
    widgetContext = 0;
    widgetSession = undefined;
    while (!widgetContext && Date.now() < deadline) {
      const tree = await cdp('Page.getFrameTree');
      const child = tree.frameTree.childFrames?.find((item: any) => item.frame.url === 'about:srcdoc');
      let context = child ? contexts.get(child.frame.id) : undefined;
      if (!context) {
        for (const [frameId, childSession] of childTargets) {
          if (contexts.get(frameId)?.session === childSession) { context = contexts.get(frameId); break; }
        }
      }
      if (context) { widgetContext = context.id; widgetSession = context.session; }
      if (!widgetContext) await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.ok(widgetContext, `Opaque sandbox execution context must exist: ${JSON.stringify([...contexts])}`);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reducedMotion ? 'reduce' : 'no-preference' }] }, widgetSession);
    await send('Emulation.setCPUThrottlingRate', { rate: cpuRate }, widgetSession);
    await waitFor("!!document.querySelector('.mcp-review,.mcp-nodes')", true);
    await widget('document.fonts.ready.then(()=>true)');
    await waitFor('window.t4Fixture.initializations === 1');
    assert.equal(await evaluate('window.t4Fixture.resourceDigest'), widgetDigest, 'Every screenshot must use the same generated resource');
    await settleSize();
    assert.deepEqual(await evaluate('window.t4Fixture.notifications'), ['ui/notifications/initialized']);
    assert.equal(await evaluate("document.querySelector('#t4-widget-frame').getAttribute('sandbox')"), 'allow-scripts');
    assert.equal(await evaluate("(() => {try {return document.querySelector('#t4-widget-frame').contentWindow.document.body !== null;}catch{return false;}})()"), false, 'Parent must not read the opaque sandbox DOM');
  };
  const pointer = async (selector: string, child = true): Promise<void> => {
    if (child) await settleSize();
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    const rectangle = await (child ? widget : evaluate)(`(() => {const element=document.querySelector(${JSON.stringify(selector)});if(!element)throw Error('Selector missing');const rect=element.getBoundingClientRect();return {x:rect.x,y:rect.y,width:rect.width,height:rect.height};})()`);
    let offset = child ? await evaluate("(() => {const r=document.querySelector('#t4-widget-frame').getBoundingClientRect();return {x:r.x,y:r.y};})()") : { x: 0, y: 0 };
    if (offset.y + rectangle.y + rectangle.height > 870 || offset.y + rectangle.y < 0) {
      await evaluate(`(() => {const scroll=document.querySelector('.t4-local-main');if(scroll)scroll.scrollTop+=${offset.y + rectangle.y - 300};else window.scrollBy(0,${offset.y + rectangle.y - 300});})()`);
      await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
      offset = child ? await evaluate("(() => {const r=document.querySelector('#t4-widget-frame').getBoundingClientRect();return {x:r.x,y:r.y};})()") : { x: 0, y: 0 };
    }
    const x = offset.x + rectangle.x + rectangle.width / 2;
    const y = offset.y + rectangle.y + rectangle.height / 2;
    assert.ok(x >= 0 && x < await evaluate('innerWidth') && y >= 0 && y < 900, `Click must be visible: ${selector} ${x},${y}`);
    if (child) {
      assert.equal(await evaluate(`document.elementFromPoint(${x},${y})?.id`), 't4-widget-frame', `Parent hit target must be the iframe: ${selector}`);
      assert.equal(await widget(`Boolean(document.elementFromPoint(${rectangle.x + rectangle.width / 2},${rectangle.y + rectangle.height / 2})?.closest(${JSON.stringify(selector)}))`), true, `Child hit target must be the requested control: ${selector}`);
    }
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const key = async (value: string, code = value, windowsVirtualKeyCode?: number, child = false): Promise<void> => {
    const targetSession = child ? widgetSession : sessionId;
    await send('Input.dispatchKeyEvent', { type: value === 'Enter' ? 'keyDown' : 'rawKeyDown', key: value, code, ...(value === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}), ...(windowsVirtualKeyCode ? { windowsVirtualKeyCode } : {}) }, targetSession);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: value, code, ...(windowsVirtualKeyCode ? { windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode } : {}) }, targetSession);
  };
  const shot = async (name: string): Promise<void> => {
    await settleSize();
    await widget("Promise.all(document.getAnimations().filter(a=>a.playState==='running').map(a=>a.finished)).then(()=>true)");
    const data = await cdp('Page.captureScreenshot', { format: 'png' });
    const filename = `${name}.png`; screenshots.push(filename);
    await writeFile(join(output, filename), Buffer.from(data.data, 'base64'));
  };
  const layout = async (width: number, shell: boolean): Promise<Record<string, unknown>> => {
    await settleSize();
    const outer = await evaluate(`(() => {const desktop=document.querySelector('.msc-desktop-sidebar');const mobile=document.querySelector('.msc-mobile-menu');const visible=e=>!!e&&getComputedStyle(e).display!=='none'&&e.getBoundingClientRect().width>0;return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,desktop:visible(desktop),mobile:visible(mobile),main:!!document.querySelector('.msc-main-column > main')};})()`);
    const inner = await widget(`({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,viewportHeight:innerHeight,scrollHeight:document.documentElement.scrollHeight,buttons:[...document.querySelectorAll('button')].map(e=>({height:e.getBoundingClientRect().height,width:e.getBoundingClientRect().width,disabled:e.disabled})),theme:document.querySelector('.mcp-widget').dataset.theme,lang:document.querySelector('.mcp-widget').lang})`);
    assert.ok(outer.scrollWidth <= width + 1, `Outer horizontal overflow: ${JSON.stringify(outer)}`);
    assert.ok(inner.scrollWidth <= inner.width + 1, `Widget horizontal overflow: ${JSON.stringify(inner)}`);
    for (const button of inner.buttons) assert.ok(button.height >= 46 && button.width >= 46, `Tap size: ${JSON.stringify(button)}`);
    if (shell) { assert.equal(outer.main, true); assert.equal(width === 1280 ? outer.desktop : outer.mobile, true); }
    return { outer, inner };
  };
  const math = async (scope: string): Promise<void> => {
    const rendered = await widget(`(() => {const element=document.querySelector(${JSON.stringify(scope)});return {math:element.querySelectorAll('math').length,rawDollar:element.innerText.includes('$'),hiddenHtml:[...element.querySelectorAll('.katex-html')].every(e=>getComputedStyle(e).display==='none')};})()`);
    assert.ok(rendered.math > 0, `Real MathML must render in ${scope}`);
    assert.equal(rendered.rawDollar, false, `Raw LaTeX delimiters must not appear in ${scope}`);
    assert.equal(rendered.hiddenHtml, true, 'Visual output must not require KaTeX fonts');
  };

  for (const width of process.env.T4_BOUNDARIES_ONLY === '1' ? [] : [1280, 390]) for (const theme of ['day', 'night']) for (const locale of ['zh', 'en']) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await navigate(`theme=${theme}&locale=${locale}`);
    const recall = await layout(width, true);
    await math('.mcp-review-front');
    assert.equal(await evaluate('window.t4Fixture.calls.length'), 0);
    assert.equal(await widget("!!document.querySelector('.mcp-review-answer')"), false);
    await shot(`app-review-recall-${width}-${theme}-${locale}`);
    await pointer('[data-testid="review-reveal"]');
    await waitFor("document.activeElement === document.querySelector('.mcp-review-answer h3')", true);
    assert.equal(await evaluate('window.t4Fixture.calls.length'), 0, 'Reveal must never write');
    const revealed = await layout(width, true);
    await math('.mcp-review-back');
    await shot(`app-review-revealed-${width}-${theme}-${locale}`);
    await pointer('[data-testid="review-know"]');
    await waitFor("!!document.querySelector('[data-testid=review-saved]')", true);
    await waitFor("document.activeElement === document.querySelector('[data-testid=review-saved]')", true);
    const calls = await evaluate('window.t4Fixture.calls');
    assert.deepEqual(calls.map((call: any) => call.name), ['prepare_review_grade', 'grade_review_card']);
    assert.equal(calls[0].arguments.choice, 'know'); assert.equal(calls[1].arguments.operationId, calls[0].arguments.operationId);
    assert.equal(await evaluate('window.t4Fixture.effects'), 1);
    await shot(`app-review-saved-${width}-${theme}-${locale}`);
    await navigate(`theme=${theme}&locale=${locale}&view=nodes`);
    const nodeLayout = await layout(width, true);
    await math('.mcp-nodes');
    assert.deepEqual(await widget("[...document.querySelectorAll('[data-node-state]')].map(e=>e.dataset.nodeState)"), ['open', 'got_it', 'stuck', 'break']);
    assert.equal(await evaluate('window.t4Fixture.calls.length'), 0);
    await shot(`app-nodes-${width}-${theme}-${locale}`);
    if (width === 390) {
      await pointer('.msc-mobile-menu', false);
      await waitFor("!!document.querySelector('.msc-sidebar-nav.is-drawer')");
      await shot(`app-current-mobile-navigation-${theme}-${locale}`);
      await key('Escape', 'Escape', 27);
      await waitFor("!document.querySelector('.msc-sidebar-nav.is-drawer')");
    }
    await navigate(`theme=${theme}&locale=${locale}&view=nodes`, true);
    const standalone = await layout(width, false);
    await shot(`simulated-host-nodes-${width}-${theme}-${locale}`);
    await navigate(`theme=${theme}&locale=${locale}`, true);
    await pointer('[data-testid="review-reveal"]');
    await waitFor("!!document.querySelector('.mcp-review-answer')", true);
    await shot(`simulated-host-review-${width}-${theme}-${locale}`);
    assertions.push({ check: 'responsive-matrix', width, theme, locale, recall, revealed, nodeLayout, standalone, calls: calls.map((call: any) => ({ name: call.name, choice: call.arguments.choice })), syntheticEffects: 1 });
  }

  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: false });
  for (const boundary of ['gate=closed', 'host=readonly']) {
    await navigate(`theme=day&locale=en&${boundary}`);
    await pointer('[data-testid="review-reveal"]');
    await waitFor("document.querySelectorAll('.mcp-review-actions button:disabled').length === 2", true);
    await pointer('[data-testid="review-know"]');
    assert.equal(await evaluate('window.t4Fixture.calls.length'), 0);
    assert.equal(await evaluate('window.t4Fixture.effects'), 0);
    await shot(`app-${boundary.replace('=', '-')}-390-day-en`);
    assertions.push({ check: boundary, calls: 0, syntheticEffects: 0 });
  }

  await navigate('theme=day&locale=en&fail=once');
  await pointer('[data-testid="review-reveal"]');
  await pointer('[data-testid="review-again"]');
  await waitFor("!!document.querySelector('[data-testid=review-retry]')", true);
  await waitFor("document.activeElement === document.querySelector('[data-testid=review-retry]')", true);
  const failedCalls = await evaluate('window.t4Fixture.calls');
  assert.equal(await evaluate('window.t4Fixture.effects'), 1);
  await shot('app-lost-acknowledgement-retry-390-day-en');
  await key('Enter', 'Enter', 13, true);
  await waitFor("!!document.querySelector('[data-testid=review-saved]')", true);
  const replayCalls = await evaluate('window.t4Fixture.calls');
  assert.deepEqual(replayCalls.map((call: any) => call.name), ['prepare_review_grade', 'grade_review_card', 'grade_review_card']);
  assert.deepEqual(replayCalls[1].arguments, replayCalls[2].arguments, 'Retry must preserve the entire operation tuple and capability');
  assert.equal(await evaluate('window.t4Fixture.effects'), 1, 'Lost acknowledgement must replay a single synthetic effect');
  await shot('app-replayed-saved-390-day-en');
  assertions.push({ check: 'lost-acknowledgement-retry', choice: failedCalls[0].arguments.choice, prepareCalls: 1, gradeCalls: 2, stableTuple: true, syntheticEffects: 1 });

  await navigate('theme=day&locale=en');
  await evaluate("window.t4Fixture.setHostContext({theme:'dark',locale:'zh-CN'})");
  await waitFor("document.querySelector('.mcp-widget').dataset.theme === 'night' && document.querySelector('.mcp-widget').lang === 'zh-CN'", true);
  assert.equal(await evaluate('window.t4Fixture.calls.length'), 0);
  assertions.push({ check: 'host-context-update', theme: 'night', locale: 'zh-CN', calls: 0 });

  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await cdp('Emulation.setCPUThrottlingRate', { rate: 4 });
  reducedMotion = true; cpuRate = 4;
  await navigate('theme=day&locale=en');
  // Double every computed font size; preserves a 390 CSS-pixel viewport instead of zooming it wider.
  await widget(`(() => {const sizes=[...document.querySelectorAll('.mcp-widget,.mcp-widget *')].map(e=>[e,parseFloat(getComputedStyle(e).fontSize)]);for(const [element,size] of sizes)element.style.fontSize=(size*2)+'px';})()`);
  await shot('app-reduced-motion-text200-cpu4x-before-reveal-390-day-en');
  const started = Date.now();
  await pointer('[data-testid="review-reveal"]');
  await waitFor("document.activeElement === document.querySelector('.mcp-review-answer h3')", true);
  // Newly revealed elements also receive the same text enlargement.
  await widget(`(() => {const style=document.createElement('style');style.textContent='.mcp-widget h3{font-size:30px!important}.mcp-review-back{font-size:32px!important}.mcp-widget .mcp-widget-note{font-size:30px!important}.mcp-widget-button{font-size:32px!important}.mcp-widget .mcp-widget-meta{font-size:26px!important}.mcp-widget .mcp-widget-notice{font-size:26px!important}';document.head.append(style);})()`);
  const enlarged = await layout(390, true);
  const enlargedFonts = await widget("({body:getComputedStyle(document.querySelector('.mcp-widget')).fontSize,answer:getComputedStyle(document.querySelector('.mcp-review-answer h3')).fontSize,buttons:[...document.querySelectorAll('.mcp-review-actions button')].map(e=>getComputedStyle(e).fontSize)})");
  assert.deepEqual(enlargedFonts, { body: '32px', answer: '30px', buttons: ['32px', '32px'] });
  const animations = await widget("document.getAnimations().filter(a=>a.playState==='running').length");
  assert.equal(animations, 0);
  const focus = await widget("({tag:document.activeElement.tagName,outline:getComputedStyle(document.activeElement).outlineWidth,answerAnimation:getComputedStyle(document.querySelector('.mcp-review-answer')).animationName})");
  assert.equal(focus.tag, 'H3'); assert.equal(focus.answerAnimation, 'none');
  const keyboardPath: unknown[] = [];
  for (let tabs = 0; tabs < 4; tabs++) {
    const previous = await widget('document.activeElement.outerHTML');
    await key('Tab', 'Tab', 9, true);
    await waitFor(`document.activeElement.outerHTML !== ${JSON.stringify(previous)}`, true);
    const focused = await widget("({tag:document.activeElement.tagName,className:document.activeElement.className,testid:document.activeElement.dataset?.testid,inAnswer:!!document.activeElement.closest('.mcp-review-answer')})");
    keyboardPath.push(focused);
    if (focused.testid === 'review-again') break;
    // Chrome also gives a scrollable display formula a native keyboard stop at 200% text.
    assert.equal(focused.inAnswer, true, `Keyboard order must remain in the answer before the rating buttons: ${JSON.stringify(focused)}`);
  }
  assert.equal(await widget('document.activeElement.dataset.testid'), 'review-again');
  const keyboardOutline = await widget('getComputedStyle(document.activeElement).outlineWidth');
  assert.ok(parseFloat(keyboardOutline) > 0, 'Keyboard focus must be visible');
  await key('Enter', 'Enter', 13, true);
  await waitFor("!!document.querySelector('[data-testid=review-saved]')", true);
  const elapsedMs = Date.now() - started;
  assert.equal(await evaluate('window.t4Fixture.effects'), 1);
  await shot('app-reduced-motion-text200-cpu4x-390-day-en');
  assertions.push({ check: 'mobile-reduced-motion-text200-cpu4x', enlarged, enlargedFonts, activeAnimations: animations, focus, keyboardPath, keyboardOutline, elapsedMs, choice: 'again', syntheticEffects: 1 });
  assert.deepEqual(await evaluate('window.t4Fixture.failures'), []);
  assert.deepEqual(blockedRequests, [], 'Self-contained resource must not even attempt live transports or external assets');
  assert.deepEqual(runtimeErrors, [], `Browser runtime exceptions: ${JSON.stringify(runtimeErrors)}`);
  succeeded = true;
  console.log(JSON.stringify({ passed: true, checks: assertions.length, screenshots: screenshots.length, blockedNetworkRequests: blockedRequests.length }, null, 2));
} catch (error) {
  failureMessage = error instanceof Error ? error.stack || error.message : String(error);
  throw error;
} finally {
  await writeFile(join(output, 'browser-checks.json'), JSON.stringify({
    passed: succeeded, failureMessage, assertions, screenshots, blockedRequests: [...new Set(blockedRequests)], runtimeErrors,
    environment: { baseUrl, chromium: process.env.STUDYWAM_CHROME || '/usr/bin/chromium', localSyntheticOnly: true, iframeSandbox: 'allow-scripts', realApis: false, widgetDigest, boundaryDebugOnly: process.env.T4_BOUNDARIES_ONLY === '1' },
  }, null, 2) + '\n');
  ws?.close();
  if (chrome.exitCode === null) {
    const exited = new Promise(resolve => chrome.once('exit', resolve)); chrome.kill('SIGTERM'); await exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
