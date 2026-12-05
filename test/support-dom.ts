import { JSDOM } from "jsdom";

/*
 * 最小 DOM 测试底座。
 *
 * 仓库里原有的测试要么是纯函数、要么是 SSR 字符串断言，都验证不了
 * "点一下会发生什么"。这里用 JSDOM + react-dom/client 提供真实的
 * 挂载 / 点击 / 事件派发能力，值当的地方再配浏览器测试。
 */

const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div></body></html>", {
  pretendToBeVisual: true,
  url: "http://localhost/",
});

const { window } = dom;

// JSDOM 的浏览器语言是 en-US；这里的组件测试断言中文界面，所以按「用户选过中文」处理。
// 英文界面由 test/i18n-*.test.ts 单独覆盖。
window.localStorage.setItem("studywam-locale", "zh");

// React DOM 需要这些全局量
const g = globalThis as Record<string, unknown>;
/** Node 里 navigator 只有 getter，要用 defineProperty 覆盖。 */
const define = (key: string, value: unknown) => {
  Object.defineProperty(g, key, { value, writable: true, configurable: true });
};

define("window", window);
define("document", window.document);
define("navigator", window.navigator);
define("HTMLElement", window.HTMLElement);
define("Node", window.Node);
define("Event", window.Event);
define("MouseEvent", window.MouseEvent);
/*
  Blob 必须是 JSDOM 那一份：组件里用 `stored.blob instanceof Blob` 判断，
  而 Node 自己的 Blob 与 JSDOM 的不是同一个类，混用会被判成"读不出来"。
*/
define("Blob", window.Blob);
define("FileReader", window.FileReader);
define("getComputedStyle", window.getComputedStyle.bind(window));
define("requestAnimationFrame", window.requestAnimationFrame.bind(window));
define("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
define("IS_REACT_ACT_ENVIRONMENT", true);

export { window };

export type Mounted = {
  container: HTMLElement;
  /** 用新的 props 重新渲染同一个组件树（state 会保留，模拟"数据更新"）。 */
  rerender: () => Promise<void>;
  unmount: () => void;
  html: () => string;
  /** 找到第一个匹配的元素；找不到就抛错（测试里比 null 检查好读）。 */
  find: (selector: string) => Element;
  findAll: (selector: string) => Element[];
  click: (selector: string) => Promise<void>;
};

/**
 * 挂载一个 React 元素并在每次更新后冲刷微任务，让 effect 跑完。
 * `render` 每次被调用时重新求值，所以 `rerender()` 能带上最新数据。
 */
export async function mount(render: () => unknown): Promise<Mounted> {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");

  /*
    每次挂载都用**全新的容器**：复用同一个 #root 会让上一个用例的组件树残留，
    React 也会警告"容器已经传过 createRoot"。unmount 时把容器一起摘掉。
  */
  const host = window.document.getElementById("root") as HTMLElement;
  const container = window.document.createElement("div");
  host.appendChild(container);
  const root = createRoot(container);

  /*
    冲刷异步链：组件里的 effect 往往串了好几个 await（读 IndexedDB → 转 dataURL
    → setState），只让出一次微任务会在中途就断言，看起来像"功能没生效"。
    这里连续让出若干轮，并额外等一个宏任务，确保 state 更新已经落到 DOM 上。
  */
  const flush = async () => {
    for (let i = 0; i < 8; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
  };

  await act(async () => {
    root.render(render() as never);
  });
  await flush();

  return {
    container,
    rerender: async () => {
      await act(async () => {
        root.render(render() as never);
      });
      await flush();
    },
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
    html: () => container.innerHTML,
    find: (selector: string) => {
      // Dialog/menu components may portal their fixed layer to <body> so it is
      // not clipped by an app-shell scroll container. Prefer the mounted tree,
      // then fall back to that portal surface.
      const el = container.querySelector(selector) || window.document.body.querySelector(selector);
      if (!el) throw new Error(`找不到元素：${selector}`);
      return el;
    },
    findAll: (selector: string) => {
      const local = [...container.querySelectorAll(selector)];
      return local.length ? local : [...window.document.body.querySelectorAll(selector)];
    },
    click: async (selector: string) => {
      const el = container.querySelector(selector) || window.document.body.querySelector(selector);
      if (!el) throw new Error(`找不到要点击的元素：${selector}`);
      await act(async () => {
        el.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await flush();
    },
  };
}

/** 把 React 元素渲染成静态 HTML（不挂载，用于对比结构）。 */
export async function renderStatic(element: unknown): Promise<string> {
  const React = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  void React;
  return renderToStaticMarkup(element as never);
}
