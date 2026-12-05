import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installKeyboardViewportSync } from "../src/pwa/keyboardViewport.ts";

/*
 * iOS 键盘遮挡修复：根因是 100dvh/100svh 不会跟着键盘收缩（这两个单位只
 * 感知地址栏/工具栏的展开收起，键盘被当成盖在视口上面的覆盖层）。
 * window.visualViewport 才会真实反映"键盘弹出后还剩多少可视高度"。
 *
 * 这里用可注入的 target（跟 installViewportLock(target: Document) 同一个
 * 模式）测试纯逻辑：不依赖 jsdom 是否实现了 visualViewport（大多数版本
 * 不实现），也不需要真实布局。它覆盖高度、视口位置，并确认同步器不接管
 * 外层 document scroll；
 * "实际渲染高度、composer 是否仍在可视区域内"仍必须用浏览器渲染和真实
 * iPad/WebKit acceptance 验证，不能由这个 fake target 单独证明。
 */

type Listener = () => void;

function makeFakeTarget(initialHeight: number) {
  const listeners: Record<string, Listener[]> = {};
  const windowListeners: Record<string, Listener[]> = {};
  const properties = new Map<string, string>();
  const documentListeners: Record<string, Listener[]> = {};
  const documentElement = {
    scrollTop: 0,
    shell: "",
    getAttribute(name: string) { return name === "data-root-shell" ? this.shell : null; },
    style: {
      setProperty: (key: string, value: string) => { properties.set(key, value); },
      removeProperty: (key: string) => { properties.delete(key); },
    },
  };
  const body = { scrollTop: 0 };
  const scrollState = { value: 0 };
  let scrollToCalls = 0;
  const visualViewport = {
    scale: 1,
    height: initialHeight,
    offsetTop: 0,
    pageTop: 0,
    addEventListener: (type: string, handler: Listener) => {
      (listeners[type] ||= []).push(handler);
    },
    removeEventListener: (type: string, handler: Listener) => {
      listeners[type] = (listeners[type] || []).filter((item) => item !== handler);
    },
    dispatch: (type: string) => {
      for (const handler of [...(listeners[type] || [])]) handler();
    },
  };
  const target = {
    visualViewport,
    innerHeight: initialHeight,
    get scrollY() { return scrollState.value; },
    set scrollY(value: number) { scrollState.value = value; },
    document: {
      documentElement,
      body,
      activeElement: null as unknown,
      querySelector: (selector: string) => (selector === ".msc-app" ? {} : null),
      addEventListener: (type: string, handler: Listener) => {
        (documentListeners[type] ||= []).push(handler);
      },
      removeEventListener: (type: string, handler: Listener) => {
        documentListeners[type] = (documentListeners[type] || []).filter((item) => item !== handler);
      },
    },
    getComputedStyle: (node: { computed: unknown }) => node.computed,
    documentListeners,
    scrollTo: (_x: number, _y: number) => {
      scrollState.value = 0;
      scrollToCalls += 1;
    },
    addEventListener: (type: string, handler: Listener) => {
      (windowListeners[type] ||= []).push(handler);
    },
    removeEventListener: (type: string, handler: Listener) => {
      windowListeners[type] = (windowListeners[type] || []).filter((item) => item !== handler);
    },
    dispatchWindow: (type: string) => {
      for (const handler of [...(windowListeners[type] || [])]) handler();
    },
    properties,
    listenerCount: (type: string) => (listeners[type] || []).length,
    windowListenerCount: (type: string) => (windowListeners[type] || []).length,
    get scrollToCalls() { return scrollToCalls; },
  };
  return target;
}

test("挂载时立刻写入一次当前可视高度，不用等第一次 resize 事件", () => {
  const target = makeFakeTarget(812);
  installKeyboardViewportSync(target as unknown as Window);
  assert.equal(target.properties.get("--msc-app-height"), "812px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "0px");
  assert.equal(target.properties.get("--msc-visual-viewport-bottom"), "812px");
});

test("visualViewport 的 resize/scroll 事件都会重新写入高度和位置", () => {
  const target = makeFakeTarget(812);
  installKeyboardViewportSync(target as unknown as Window);

  // 模拟键盘弹出：可视高度变小。
  target.visualViewport.height = 500;
  target.visualViewport.offsetTop = 18;
  target.visualViewport.pageTop = 18;
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.get("--msc-app-height"), "500px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "18px");
  assert.equal(target.properties.get("--msc-visual-viewport-bottom"), "518px");

  target.visualViewport.height = 480;
  target.visualViewport.offsetTop = 12;
  target.visualViewport.pageTop = 12;
  target.visualViewport.dispatch("scroll");
  assert.equal(target.properties.get("--msc-app-height"), "480px");
  assert.equal(target.properties.get("--msc-visual-viewport-page-top"), "12px");
  // 输入条不再单独上抬：缩短的是整个外壳，inset 变量由 CSS 默认值保持 0。
  assert.equal(target.properties.has("--msc-keyboard-inset-bottom"), false);
});

test("iOS 以外不接管外层 document scroll，位置交给具体 surface 维护", () => {
  const target = makeFakeTarget(812);
  installKeyboardViewportSync(target as unknown as Window);

  target.scrollY = 120;
  target.document.documentElement.scrollTop = 120;
  target.document.body.scrollTop = 120;
  target.visualViewport.pageTop = 120;
  target.dispatchWindow("scroll");

  assert.equal(target.scrollY, 120);
  assert.equal(target.document.documentElement.scrollTop, 120);
  assert.equal(target.document.body.scrollTop, 120);
  assert.equal(target.scrollToCalls, 0);
  assert.equal(target.windowListenerCount("scroll"), 0);
});

test("卸载后移除事件监听，并清掉写过的自定义属性", () => {
  const target = makeFakeTarget(812);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  assert.equal(target.listenerCount("resize"), 1);
  assert.equal(target.listenerCount("scroll"), 1);

  dispose();
  assert.equal(target.properties.has("--msc-app-height"), false);
  assert.equal(target.properties.has("--msc-visual-viewport-top"), false);
  assert.equal(target.properties.has("--msc-visual-viewport-bottom"), false);
  assert.equal(target.properties.has("--msc-visual-viewport-page-top"), false);
  assert.equal(target.listenerCount("resize"), 0);
  assert.equal(target.listenerCount("scroll"), 0);
  assert.equal(target.windowListenerCount("scroll"), 0);

  // 卸载后事件不应该再生效（哪怕监听没删干净）。
  target.visualViewport.height = 300;
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.has("--msc-app-height"), false);
});

test("没有 visualViewport 支持时安全降级：不抛错，返回一个 no-op 清理函数", () => {
  const target = { visualViewport: null, document: { documentElement: {} } };
  let dispose: () => void = () => {};
  assert.doesNotThrow(() => { dispose = installKeyboardViewportSync(target as unknown as Window); });
  assert.equal(typeof dispose, "function");
  assert.doesNotThrow(() => dispose());
});

test("Safari/PWA focus zoom 不作为键盘压缩再次重排 shell，恢复比例后继续同步", () => {
  const target = makeFakeTarget(844);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  target.visualViewport.scale = 1.5;
  target.visualViewport.height = 320;
  target.visualViewport.offsetTop = 180;
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.get("--msc-app-height"), "844px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "0px");
  target.visualViewport.scale = 1;
  target.visualViewport.height = 320;
  target.visualViewport.offsetTop = 12;
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.get("--msc-app-height"), "320px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "12px");
  assert.equal(target.scrollToCalls, 0);
  dispose();
});

test("Safari 工具栏/旋转 resize 与返回页面 pageshow 刷新几何，清理后不再响应", () => {
  const target = makeFakeTarget(844);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  target.visualViewport.height = 700;
  target.dispatchWindow("resize");
  assert.equal(target.properties.get("--msc-app-height"), "700px");
  target.visualViewport.height = 800;
  target.dispatchWindow("pageshow");
  assert.equal(target.properties.get("--msc-app-height"), "800px");
  dispose();
  assert.equal(target.windowListenerCount("resize"), 0);
  assert.equal(target.windowListenerCount("pageshow"), 0);
});

/** iOS 主屏 App（navigator.standalone、黑色半透明状态栏、铺满整屏）。 */
function makeStandalone(viewportHeight: number, { innerWidth = 390, screen = { width: 390, height: 844 } } = {}) {
  const target = makeFakeTarget(viewportHeight) as ReturnType<typeof makeFakeTarget> & Record<string, unknown>;
  const document = target.document as typeof target.document & { activeElement: unknown };
  document.activeElement = null;
  Object.assign(target, { innerWidth, screen, navigator: { standalone: true } });
  return { target, focus: (element: unknown) => { document.activeElement = element; } };
}

test("主屏 App 没有聚焦输入框时铺满整屏，不跟着偏小的 visualViewport 缩短（输入框不再浮在三分之一处）", () => {
  const { target } = makeStandalone(610);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  assert.equal(target.properties.get("--msc-app-height"), "844px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "0px");
  assert.equal(target.properties.get("--msc-keyboard-safe-bottom"), "env(safe-area-inset-bottom, 0px)");
  dispose();
});

test("主屏 App 聚焦输入框时按可视高度给键盘让位，但不把 offsetTop 写进外壳 top；失焦后回到整屏", () => {
  const { target, focus } = makeStandalone(844);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  focus({ tagName: "TEXTAREA", isContentEditable: false });
  target.visualViewport.height = 500;
  target.visualViewport.offsetTop = 80;
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.get("--msc-app-height"), "500px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "0px");
  assert.equal(target.properties.get("--msc-keyboard-safe-bottom"), "0px");
  focus({ tagName: "INPUT", type: "checkbox", isContentEditable: false });
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.get("--msc-app-height"), "844px");
  dispose();
  assert.equal(target.windowListenerCount("focusin"), 0);
  assert.equal(target.windowListenerCount("focusout"), 0);
});

test("iPad 分屏 / 台前调度的窗口比屏幕窄，继续用测得的可视高度；横屏整屏用屏幕短边", () => {
  const split = makeStandalone(700, { innerWidth: 507, screen: { width: 1024, height: 1366 } });
  installKeyboardViewportSync(split.target as unknown as Window);
  assert.equal(split.target.properties.get("--msc-app-height"), "700px");
  const landscape = makeStandalone(900, { innerWidth: 1366, screen: { width: 1024, height: 1366 } });
  installKeyboardViewportSync(landscape.target as unknown as Window);
  assert.equal(landscape.target.properties.get("--msc-app-height"), "1024px");
});

test("浏览器标签页与 Android 主屏 App（屏幕高度含系统导航栏）保持原来的可视高度同步", () => {
  for (const navigator of [{ standalone: false }, {}]) {
    const target = makeFakeTarget(700) as ReturnType<typeof makeFakeTarget> & Record<string, unknown>;
    Object.assign(target, { innerWidth: 390, screen: { width: 390, height: 844 }, navigator, matchMedia: () => ({ matches: true }) });
    installKeyboardViewportSync(target as unknown as Window);
    assert.equal(target.properties.get("--msc-app-height"), "700px");
  }
});

test("聚焦输入时外壳缩到可视高度、top 保持 0；发送后 offsetTop 变化也不会让对话区上弹", () => {
  const target = makeFakeTarget(812);
  const document = target.document as typeof target.document & { activeElement: unknown };
  document.activeElement = { tagName: "TEXTAREA", isContentEditable: false };
  const dispose = installKeyboardViewportSync(target as unknown as Window);

  target.visualViewport.height = 500;
  target.visualViewport.offsetTop = 80;
  target.visualViewport.pageTop = 80;
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.get("--msc-app-height"), "500px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "0px");
  assert.equal(target.properties.get("--msc-keyboard-safe-bottom"), "0px");
  assert.equal(target.scrollToCalls, 0);

  // 发送后输入框变矮，iOS 可能改 offsetTop；外壳 top 必须保持为 0。
  target.visualViewport.offsetTop = 24;
  target.visualViewport.pageTop = 24;
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.get("--msc-app-height"), "500px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "0px");
  dispose();
});

test("Android 窗口随键盘一起变矮（innerHeight 也缩）时照样判定键盘已弹出，home 指示条留在键盘下面", () => {
  const target = makeFakeTarget(700) as ReturnType<typeof makeFakeTarget> & Record<string, unknown>;
  const document = target.document as typeof target.document & { activeElement: unknown };
  Object.assign(target, { innerWidth: 390 });
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  document.activeElement = { tagName: "TEXTAREA", isContentEditable: false };
  target.innerHeight = 400;
  target.visualViewport.height = 400;
  target.visualViewport.dispatch("resize");
  assert.equal(target.properties.get("--msc-app-height"), "400px");
  assert.equal(target.properties.get("--msc-keyboard-safe-bottom"), "0px");
  dispose();
});

test("Chromium overlays-content：两个 viewport 都不缩，按 virtualKeyboard 报告的键盘占位缩短外壳", () => {
  const target = makeFakeTarget(800) as ReturnType<typeof makeFakeTarget> & Record<string, unknown>;
  const document = target.document as typeof target.document & { activeElement: unknown };
  const keyboardListeners: Listener[] = [];
  const virtualKeyboard = {
    boundingRect: { height: 0 },
    addEventListener: (_type: string, handler: Listener) => { keyboardListeners.push(handler); },
    removeEventListener: (_type: string, handler: Listener) => { keyboardListeners.splice(keyboardListeners.indexOf(handler), 1); },
  };
  Object.assign(target, { innerWidth: 390, navigator: { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130", virtualKeyboard } });
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  assert.equal(target.properties.get("--msc-app-height"), "800px");

  document.activeElement = { tagName: "TEXTAREA", isContentEditable: false };
  virtualKeyboard.boundingRect.height = 300;
  for (const handler of [...keyboardListeners]) handler();
  assert.equal(target.properties.get("--msc-app-height"), "500px");
  assert.equal(target.properties.get("--msc-keyboard-safe-bottom"), "0px");

  dispose();
  assert.equal(keyboardListeners.length, 0);
});

/*
 * iOS：键盘弹出时 WebKit 会把整页往上推（window.scrollY / visualViewport.offsetTop 变成正数）来露出输入框。
 * 外壳已经缩到键盘上方，这次平移只会把顶栏甚至整个界面推出屏幕，所以外壳里的输入框聚焦期间页面被按回 0。
 */
type FakeNode = Record<string, unknown> & { parentElement: FakeNode | null; style: { transform: string }; scrollTop: number };

function makeNode(parent: FakeNode | null, props: Record<string, unknown> = {}): FakeNode {
  const node: FakeNode = {
    tagName: "DIV",
    isContentEditable: false,
    isShell: false,
    parentElement: parent,
    style: { transform: "" },
    scrollTop: 0,
    scrollHeight: 100,
    clientHeight: 100,
    scrollWidth: 100,
    clientWidth: 100,
    clientTop: 0,
    computed: { position: "static", overflowY: "visible", overflowX: "visible" },
    rect: { top: 0, bottom: 0, height: 0 },
    getBoundingClientRect() { return this.rect; },
    closest(selector: string) {
      for (let current: FakeNode | null = this as FakeNode; current; current = current.parentElement) {
        if (selector === ".msc-app" && current.isShell) return current;
      }
      return null;
    },
    ...props,
  };
  return node;
}

function makeIos(height = 1024, { shell = "msc-app" } = {}) {
  const target = makeFakeTarget(height) as ReturnType<typeof makeFakeTarget> & Record<string, unknown>;
  const document = target.document as typeof target.document & { activeElement: unknown };
  Object.assign(target, {
    innerWidth: 1366,
    navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", platform: "MacIntel", maxTouchPoints: 5 },
  });
  target.document.documentElement.shell = shell;
  const app = makeNode(null, { isShell: true });
  const focus = (element: unknown) => { document.activeElement = element; target.dispatchWindow("focusin"); };
  /** WebKit 为露出输入框平移页面。 */
  const pan = (amount: number) => {
    target.scrollY = amount;
    target.visualViewport.offsetTop = amount;
    target.visualViewport.pageTop = amount;
  };
  const nextTick = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { target, app, focus, pan, nextTick };
}

test("iOS：外壳里的输入框聚焦时，键盘把页面推上去后立刻按回 0，外壳缩到键盘上方", () => {
  const { target, app, focus, pan } = makeIos(1024);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  assert.equal(target.windowListenerCount("scroll"), 1);

  focus(makeNode(makeNode(app), { tagName: "TEXTAREA" }));
  // 键盘占掉 554px（iPad 横屏拼音键盘），WebKit 同时把页面上推。
  target.visualViewport.height = 470;
  pan(540);
  target.visualViewport.dispatch("resize");
  assert.equal(target.scrollY, 0);
  assert.equal(target.properties.get("--msc-app-height"), "470px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "0px");
  assert.equal(target.properties.get("--msc-keyboard-safe-bottom"), "0px");

  // 平移有时只通过 window 的 scroll 事件、或只通过 visualViewport 的 scroll 事件报告。
  const calls = target.scrollToCalls;
  pan(300);
  target.dispatchWindow("scroll");
  assert.equal(target.scrollY, 0);
  target.scrollY = 120;
  target.visualViewport.dispatch("scroll");
  assert.equal(target.scrollY, 0);
  assert.equal(target.scrollToCalls, calls + 2);

  dispose();
  assert.equal(target.windowListenerCount("scroll"), 0);
});

test("iOS：没有平移时不调用 scrollTo；缩放中的视口偏移属于用户，不复位", () => {
  const { target, app, focus, pan } = makeIos(1024);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  focus(makeNode(app, { tagName: "TEXTAREA" }));
  target.visualViewport.height = 470;
  target.visualViewport.dispatch("resize");
  assert.equal(target.scrollToCalls, 0);

  target.visualViewport.scale = 2;
  pan(200);
  target.visualViewport.dispatch("scroll");
  assert.equal(target.scrollToCalls, 0);
  assert.equal(target.scrollY, 200);
  dispose();
});

test("iOS：键盘收起后残留的页面平移同样复位", () => {
  const { target, pan } = makeIos(1024);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  pan(180);
  target.dispatchWindow("scroll");
  assert.equal(target.scrollY, 0);
  dispose();
});

test("iOS：弹窗 / 抽屉（position: fixed）里的输入框保留系统平移，外壳保持无键盘时的高度", () => {
  const { target, app, focus, pan } = makeIos(1024);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  const layer = makeNode(app, { computed: { position: "fixed", overflowY: "visible", overflowX: "visible" } });
  focus(makeNode(makeNode(layer), { tagName: "INPUT", type: "text" }));
  target.visualViewport.height = 470;
  pan(260);
  target.visualViewport.dispatch("resize");
  target.dispatchWindow("scroll");
  assert.equal(target.scrollToCalls, 0);
  assert.equal(target.scrollY, 260);
  assert.equal(target.properties.get("--msc-app-height"), "1024px");
  assert.equal(target.properties.get("--msc-visual-viewport-top"), "0px");
  assert.equal(target.properties.get("--msc-keyboard-safe-bottom"), "env(safe-area-inset-bottom, 0px)");
  assert.equal(target.documentListeners.touchmove?.length ?? 0, 0);
  dispose();
});

test("iOS：登录页等可滚动的页面（没有 msc-app 外壳）不复位滚动、不动输入框", () => {
  const { target, focus, pan } = makeIos(1024, { shell: "" });
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  const field = makeNode(makeNode(null), { tagName: "INPUT", type: "email" });
  focus(field);
  pan(400);
  target.dispatchWindow("scroll");
  target.visualViewport.dispatch("scroll");
  assert.equal(target.scrollToCalls, 0);
  assert.equal(target.scrollY, 400);
  assert.equal(field.style.transform, "");
  dispose();
});

test("iOS：贴底输入条聚焦的一瞬间把自己报到页面上方，WebKit 无处可推；随后恢复原 transform", async () => {
  const { target, app, focus, nextTick } = makeIos(1024);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  const field = makeNode(makeNode(app), { tagName: "TEXTAREA", style: { transform: "scale(1)" } });
  focus(field);
  assert.equal(field.style.transform, "translateY(-2000px)");
  // 同一个输入框再次收到 focusin 不会把临时 transform 当成原值记下来。
  focus(field);
  await nextTick();
  assert.equal(field.style.transform, "scale(1)");
  dispose();
});

test("iOS：滚动页面里的输入框不做临时位移（否则页面被滚回顶部），键盘弹出后在它自己的滚动区里露出来", async () => {
  const { target, app, focus, nextTick } = makeIos(1024);
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  const page = makeNode(app, {
    scrollTop: 600,
    scrollHeight: 2400,
    clientHeight: 400,
    computed: { position: "static", overflowY: "auto", overflowX: "visible" },
    rect: { top: 60, bottom: 460, height: 400 },
  });
  const field = makeNode(page, { tagName: "INPUT", type: "text", rect: { top: 700, bottom: 740, height: 40 } });
  focus(field);
  assert.equal(field.style.transform, "");
  await nextTick();
  assert.equal(page.scrollTop, 600);

  target.visualViewport.height = 470;
  target.visualViewport.dispatch("resize");
  // 输入框底边 740 超出滚动区底边 460：滚到底边上方留 12px。
  assert.equal(page.scrollTop, 600 + 740 - 460 + 12);
  // 只露出一次：之后用户自己滚动不会被拉回。
  page.scrollTop = 0;
  target.visualViewport.dispatch("resize");
  assert.equal(page.scrollTop, 0);
  dispose();
});

test("iOS：键盘弹出期间，从不可滚动的区域起手的拖动不再拖走整页；滚动区里的拖动照常；失焦后撤掉监听", () => {
  const { target, app, focus } = makeIos(1024);
  const document = target.document as typeof target.document & { activeElement: unknown };
  const dispose = installKeyboardViewportSync(target as unknown as Window);
  assert.equal(target.documentListeners.touchmove?.length ?? 0, 0);
  focus(makeNode(app, { tagName: "TEXTAREA" }));
  const [touchStart] = target.documentListeners.touchstart as unknown as Array<(event: unknown) => void>;
  const [touchMove] = target.documentListeners.touchmove as unknown as Array<(event: unknown) => void>;
  const move = () => {
    let prevented = false;
    touchMove({ cancelable: true, touches: [{}], preventDefault: () => { prevented = true; } });
    return prevented;
  };

  touchStart({ target: makeNode(app) });
  assert.equal(move(), true);

  const log = makeNode(app, { scrollHeight: 900, clientHeight: 300, computed: { position: "static", overflowY: "auto", overflowX: "visible" } });
  touchStart({ target: makeNode(log) });
  assert.equal(move(), false);

  document.activeElement = null;
  target.dispatchWindow("focusout");
  assert.equal(target.documentListeners.touchmove.length, 0);
  assert.equal(target.documentListeners.touchstart.length, 0);
  dispose();
});

test("viewport meta 声明 interactive-widget=overlays-content，让键盘覆盖而不是挤扁 layout viewport", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /interactive-widget=overlays-content/);
});
