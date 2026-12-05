import test from "node:test";
import assert from "node:assert/strict";
import { acquireRootFlag, acquireRootToken } from "../src/app/rootFlags.ts";

function fakeRoot() {
  const attributes = new Map<string, string>();
  const element = {
    setAttribute: (name: string, value: string) => { attributes.set(name, value); },
    removeAttribute: (name: string) => { attributes.delete(name); },
    getAttribute: (name: string) => attributes.get(name) ?? null,
  };
  (globalThis as { document?: unknown }).document = { documentElement: element };
  return element;
}

test("没有 document 时安全跳过", () => {
  delete (globalThis as { document?: unknown }).document;
  const release = acquireRootFlag("solve-active", "true");
  const releaseToken = acquireRootToken("root-shell", "msc-app");
  assert.doesNotThrow(() => { release(); releaseToken(); });
});

test("单值标记：后来者生效，全部释放后移除，重复释放无副作用", () => {
  const root = fakeRoot();
  const first = acquireRootFlag("home-pane", "teacher");
  assert.equal(root.getAttribute("data-home-pane"), "teacher");
  const second = acquireRootFlag("home-pane", "other");
  assert.equal(root.getAttribute("data-home-pane"), "other");
  second();
  assert.equal(root.getAttribute("data-home-pane"), "teacher");
  first();
  first();
  assert.equal(root.getAttribute("data-home-pane"), null);
});

test("标记集合：按引用计数，计数归零才移除该标记", () => {
  const root = fakeRoot();
  const a = acquireRootToken("root-shell", "msc-app");
  const b = acquireRootToken("root-shell", "msc-app");
  const c = acquireRootToken("root-shell", "swam-cover");
  assert.equal(root.getAttribute("data-root-shell"), "msc-app swam-cover");
  a();
  assert.equal(root.getAttribute("data-root-shell"), "msc-app swam-cover");
  b();
  assert.equal(root.getAttribute("data-root-shell"), "swam-cover");
  b();
  c();
  assert.equal(root.getAttribute("data-root-shell"), null);
});

test("useRootFlag / RootShellMarker：挂载写属性、值变化更新、卸载清掉", async () => {
  const { JSDOM } = await import("jsdom");
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const dom = new JSDOM("<!doctype html><html><body><div id=\"host\"></div></body></html>");
  const keys = ["document", "window", "IS_REACT_ACT_ENVIRONMENT"] as const;
  const previous = keys.map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "document", { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, "window", { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
  try {
    const { RootFlag, RootShellMarker } = await import("../src/app/rootFlags.ts");
    const html = dom.window.document.documentElement;
    const root = createRoot(dom.window.document.getElementById("host")!);
    const render = (night: boolean, flagOn: boolean) => act(() => {
      root.render(React.createElement(React.Fragment, null,
        React.createElement(RootShellMarker, { shell: "msc-app", theme: night ? "night" : "day" }),
        React.createElement(RootFlag, { name: "solve-active", value: flagOn })));
    });
    await render(true, true);
    assert.equal(html.getAttribute("data-root-shell"), "msc-app");
    assert.equal(html.getAttribute("data-root-theme"), "night");
    assert.equal(html.getAttribute("data-solve-active"), "true");
    await render(false, false);
    assert.equal(html.getAttribute("data-root-theme"), "day");
    assert.equal(html.getAttribute("data-solve-active"), null);
    await act(() => { root.unmount(); });
    assert.equal(html.getAttribute("data-root-shell"), null);
    assert.equal(html.getAttribute("data-root-theme"), null);
  } finally {
    keys.forEach((key, index) => { const d = previous[index]; if (d) Object.defineProperty(globalThis, key, d); else delete (globalThis as Record<string, unknown>)[key]; });
  }
});

test("状态栏颜色跟随根元素上生效的纸色", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM('<!doctype html><html><head><meta name="theme-color" content="#101314"></head><body></body></html>');
  const previous = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  Object.assign(globalThis, { document: dom.window.document, getComputedStyle: dom.window.getComputedStyle.bind(dom.window) });
  try {
    const { syncThemeColorMeta } = await import("../src/app/rootFlags.ts");
    const meta = dom.window.document.querySelector('meta[name="theme-color"]')!;
    syncThemeColorMeta();
    assert.equal(meta.getAttribute("content"), "#101314", "没有 --paper 时不改");
    dom.window.document.documentElement.style.setProperty("--paper", "#E8E0CF");
    syncThemeColorMeta();
    assert.equal(meta.getAttribute("content"), "#E8E0CF");
  } finally {
    Object.assign(globalThis, previous);
  }
});
