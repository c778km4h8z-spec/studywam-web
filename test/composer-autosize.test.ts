import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

/*
 * P2：composer 从单行 <input> 改成自动增高的 <textarea>。
 *
 * 挂载**真实的** ChatComposer，并额外覆盖首页 HomeComposer，验证：
 *   - 元素确实是 textarea（不是 input），起步 1 行；
 *   - Enter 发送、Shift+Enter 换行（不发送）、输入法拼字中的 Enter 不发送
 *     ——这三条是既有产品约定，不能因为换了标签就意外改变；
 *   - 每次内容变化都会重新测量并把 scrollHeight 写回 style.height
 *     （用可控的 scrollHeight 桩验证这条自动增高的关键链路——JSDOM 不做
 *     真实排版，真实的"长到多高、封顶后滚动"仍要用浏览器渲染和真实
 *     iPad/WebKit acceptance 核对；这里的 CSS 测试只断言驱动那份行为的
 *     声明确实存在于源码里。
 */

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

const { ChatComposer } = await vite.ssrLoadModule("/src/solve/conversationParts.tsx");
const { HomeComposer } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
const { default: React, act } = await import("react");

test.after(async () => {
  await vite.close();
});

type HarnessApi = { chatInput: string; setChatInput: (value: string) => void };

function ComposerHarness({
  onSend,
  apiRef,
}: {
  onSend: () => void;
  apiRef: { current: HarnessApi | null };
}) {
  const [chatInput, setChatInput] = React.useState("");
  apiRef.current = { chatInput, setChatInput };
  return React.createElement(ChatComposer, {
    canUploadImages: false,
    chatImages: [],
    maxImagesThisTurn: 4,
    chatImageBusy: false,
    aiBusy: false,
    chatImgError: "",
    onSelectImages: () => {},
    onRemoveImage: () => {},
    onOpenSubscription: () => {},
    chatInput,
    setChatInput,
    onSend,
    onStop: () => {},
    VoiceInputButton: () => null,
  });
}

function HomeComposerHarness({ apiRef }: { apiRef: { current: HarnessApi | null } }) {
  const [value, setValue] = React.useState("");
  apiRef.current = { chatInput: value, setChatInput: setValue };
  return React.createElement(HomeComposer, {
    canUploadImages: false,
    images: [],
    maxImages: 4,
    busy: false,
    imageError: "",
    onSelectImages: () => {},
    onRemoveImage: () => {},
    onOpenSubscription: () => {},
    value,
    onChange: setValue,
    onSend: () => {},
    onStop: () => {},
    VoiceInputButton: () => null,
    inputId: "home-composer-test",
  });
}

function keydown(target: Element, init: KeyboardEventInit) {
  target.dispatchEvent(new window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
}

test("composer 输入框是自动增高的 textarea，1 行起步", async () => {
  const apiRef: { current: HarnessApi | null } = { current: null };
  const harness = await mount(() => React.createElement(ComposerHarness, { onSend: () => {}, apiRef }));
  try {
    const textarea = harness.find(".msc-composer-input");
    assert.equal(textarea.tagName, "TEXTAREA", "composer 应该是 textarea，不再是单行 input");
    assert.equal(textarea.getAttribute("rows"), "1", "起步只占 1 行，不预留多余空间");
  } finally {
    harness.unmount();
  }
});

test("Enter 发送；Shift+Enter 换行不发送；输入法拼字中的 Enter 不发送", async () => {
  let sendCount = 0;
  const apiRef: { current: HarnessApi | null } = { current: null };
  const harness = await mount(() => React.createElement(ComposerHarness, {
    onSend: () => { sendCount += 1; },
    apiRef,
  }));
  try {
    act(() => { apiRef.current!.setChatInput("这道题我是这么想的"); });
    await harness.rerender();
    const textarea = harness.find(".msc-composer-input");

    // Shift+Enter：不应该发送（要留给浏览器插入换行）。
    keydown(textarea, { key: "Enter", shiftKey: true });
    assert.equal(sendCount, 0, "Shift+Enter 不应该发送");

    // 输入法拼字中的 Enter（isComposing）：不应该发送。
    keydown(textarea, { key: "Enter", isComposing: true } as KeyboardEventInit);
    assert.equal(sendCount, 0, "拼字中的 Enter 不应该发送");

    // 普通 Enter：应该发送。
    keydown(textarea, { key: "Enter" });
    assert.equal(sendCount, 1, "普通 Enter 应该发送");
  } finally {
    harness.unmount();
  }
});

test("Enter 在没有内容时不发送（既有的 canSend 约定不受影响）", async () => {
  let sendCount = 0;
  const apiRef: { current: HarnessApi | null } = { current: null };
  const harness = await mount(() => React.createElement(ComposerHarness, {
    onSend: () => { sendCount += 1; },
    apiRef,
  }));
  try {
    const textarea = harness.find(".msc-composer-input");
    keydown(textarea, { key: "Enter" });
    assert.equal(sendCount, 0, "空内容时 Enter 不应该触发发送");
  } finally {
    harness.unmount();
  }
});

test("内容变化时会重新测量并把 scrollHeight 写回 style.height（自动增高的关键链路）", async () => {
  const apiRef: { current: HarnessApi | null } = { current: null };
  const harness = await mount(() => React.createElement(ComposerHarness, { onSend: () => {}, apiRef }));
  try {
    const textarea = harness.find(".msc-composer-input") as HTMLTextAreaElement;

    // JSDOM 不做真实排版，scrollHeight 永远是 0；用可控的桩模拟"内容变长
    // 之后应该量出更高的 scrollHeight"，验证 effect 确实在每次内容变化时
    // 都重新读取 scrollHeight 并写回 style.height，而不是只在挂载时量一次。
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 96 });
    act(() => { apiRef.current!.setChatInput("第一行\n第二行\n第三行"); });
    await harness.rerender();
    assert.equal(textarea.style.height, "96px");

    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 46 });
    act(() => { apiRef.current!.setChatInput(""); });
    await harness.rerender();
    assert.equal(textarea.style.height, "46px", "清空后应该重新量过，缩回单行高度");
  } finally {
    harness.unmount();
  }
});

test("首页 HomeComposer 也使用同一套自动增高逻辑", async () => {
  const apiRef: { current: HarnessApi | null } = { current: null };
  const harness = await mount(() => React.createElement(HomeComposerHarness, { apiRef }));
  try {
    const textarea = harness.find(".msc-home-composer-input") as HTMLTextAreaElement;
    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 132 });
    act(() => { apiRef.current!.setChatInput("第一行\n第二行\n第三行\n第四行"); });
    await harness.rerender();
    assert.equal(textarea.style.height, "132px");

    Object.defineProperty(textarea, "scrollHeight", { configurable: true, value: 76 });
    act(() => { apiRef.current!.setChatInput(""); });
    await harness.rerender();
    assert.equal(textarea.style.height, "76px");
  } finally {
    harness.unmount();
  }
});

test("composer 的 CSS：按钮贴底不被拉伸、增高有封顶、封顶后内部滚动", async () => {
  // 真实的"长到多高、封顶后滚动、按钮不被拉伸"用独立的真实浏览器渲染
  // 核对过（栏杆见 P2 报告）；这里断言驱动那份行为的 CSS 声明确实存在，
  // 不是只在浏览器里手工验证过一次、源码却随时可能被改掉。
  const css = await readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8");

  const rowRule = css.match(/\.msc-chat-composer-row\s*\{[^}]*\}/);
  assert.ok(rowRule, "缺少 composer 行的样式");
  assert.match(
    rowRule![0],
    /align-items:\s*end/,
    "按钮必须贴底对齐（align-items:end），否则输入框变高时按钮会被 stretch 拉伸变形",
  );

  const inputRule = css.match(/\.msc-composer-input\s*\{[^}]*\}/);
  assert.ok(inputRule, "缺少 composer 输入框的样式");
  assert.match(inputRule![0], /resize:\s*none/, "高度由内容自动决定，不需要手动拖拽");
  assert.match(inputRule![0], /overflow-y:\s*auto/, "超过封顶高度后要能在框内部滚动");
  assert.match(
    inputRule![0],
    /max-height:\s*var\(--composer-max-height\)/,
    "封顶高度必须来自 token，不能散落硬编码",
  );

  const homeInputRule = css.match(/\.msc-home-composer-input\s*\{[^}]*\}/);
  assert.ok(homeInputRule, "缺少首页 composer 输入框样式");
  assert.match(homeInputRule![0], /max-height:\s*var\(--composer-max-height\)/);
  assert.match(homeInputRule![0], /overflow-y:\s*auto/);

  const composerRule = css.match(/\.msc-composer\s*\{[^}]*\}/);
  assert.ok(composerRule, "缺少 .msc-composer 样式");
  assert.match(composerRule![0], /--composer-max-height:\s*\d/, "封顶 token 应该定义在 .msc-composer 上");
});
