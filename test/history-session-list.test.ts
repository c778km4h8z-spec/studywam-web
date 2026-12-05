import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

/*
 * P3：History = continuation。历史卡片本身可以直接点开完整对话，管理动作
 * （重命名/加入错题本/删除）收进卡片右侧一个始终可见、不依赖 hover 的
 * "⋯"菜单——挂载**真实的** HistorySessionList + HistorySessionActions +
 * InlineRename，用真实的 click 事件验证，不是只读源码有没有某个函数名。
 */

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

const { default: HistorySessionList } = await vite.ssrLoadModule("/src/history/HistorySessionList.tsx");
const { default: React, act } = await import("react");

test.after(async () => {
  await vite.close();
});

function session(overrides = {}) {
  return {
    id: "session-1",
    problem: "二次函数求顶点",
    title: "",
    createdAt: "2026-09-10T09:00:00.000Z",
    updatedAt: "2026-09-10T09:00:00.000Z",
    messages: [
      { role: "user", displayText: "题目" },
      { role: "assistant", displayText: "先设未知数" },
    ],
    ...overrides,
  };
}

test("点击卡片主体直接调用 onContinue（同一个会话对象，同一个 id），不再有中间步骤", async () => {
  const continued: unknown[] = [];
  const theSession = session();
  const harness = await mount(() => React.createElement(HistorySessionList, {
    sessions: [theSession],
    onRename: () => {},
    onDelete: () => {},
    onAddToWrongBook: () => {},
    addingHistoryId: null,
    isHistoryLinked: () => false,
    onContinue: (s: unknown) => continued.push(s),
    continuingHistoryId: null,
    focusSessionId: "",
    emptyText: "空",
  }));
  try {
    const openButton = harness.find(".msc-history-card-open") as HTMLButtonElement;
    assert.equal(openButton.disabled, false, "有完整消息的会话，卡片必须可点");
    await harness.click(".msc-history-card-open");
    assert.equal(continued.length, 1, "点一次卡片应该直接触发一次 onContinue");
    assert.equal((continued[0] as { id: string }).id, "session-1", "必须是同一个 conversationId");
    assert.equal(continued[0], theSession, "必须是同一个会话对象，不是摘要/副本");
  } finally {
    harness.unmount();
  }
});

test("summaryOnly（只有摘要、没有完整消息）的会话，卡片主体禁用，点了不会触发 onContinue", async () => {
  const continued: unknown[] = [];
  const harness = await mount(() => React.createElement(HistorySessionList, {
    sessions: [session({ summaryOnly: true })],
    onRename: () => {},
    onDelete: () => {},
    onAddToWrongBook: () => {},
    addingHistoryId: null,
    isHistoryLinked: () => false,
    onContinue: (s: unknown) => continued.push(s),
    continuingHistoryId: null,
    focusSessionId: "",
    emptyText: "空",
  }));
  try {
    const openButton = harness.find(".msc-history-card-open") as HTMLButtonElement;
    assert.equal(openButton.disabled, true);
    await harness.click(".msc-history-card-open");
    assert.equal(continued.length, 0, "disabled 按钮不应该触发 onContinue");
  } finally {
    harness.unmount();
  }
});

test("⋯ 菜单：点击触发按钮和菜单里的每一项都不会误触发卡片的 onContinue", async () => {
  const continued: unknown[] = [];
  const renamed: unknown[] = [];
  const deleted: unknown[] = [];
  const addedToWrongBook: unknown[] = [];
  const harness = await mount(() => React.createElement(HistorySessionList, {
    sessions: [session()],
    onRename: (id: string, title: string) => renamed.push([id, title]),
    onDelete: (id: string) => deleted.push(id),
    onAddToWrongBook: (s: any) => addedToWrongBook.push(s),
    addingHistoryId: null,
    isHistoryLinked: () => false,
    onContinue: (s: unknown) => continued.push(s),
    continuingHistoryId: null,
    focusSessionId: "",
    emptyText: "空",
  }));
  try {
    await harness.click(".msc-history-menu-trigger");
    assert.equal(continued.length, 0, "打开 ⋯ 菜单本身不应该触发 onContinue");
    assert.ok(harness.find(".msc-action-menu"), "菜单应该已经打开");

    const deleteButton = harness.findAll(".msc-action-menu button")
      .find((button) => button.textContent?.includes("删除")) as HTMLButtonElement;
    assert.ok(deleteButton, "菜单里应该有删除");
    act(() => { deleteButton.click(); });
    await harness.rerender();
    assert.equal(continued.length, 0, "点删除不应该触发 onContinue");
    assert.deepEqual(deleted, ["session-1"], "删除应该仍然可用，且传对 id");
  } finally {
    harness.unmount();
  }
});

test("⋯ 菜单：存进书本仍然可用，且存过之后菜单显示已存入而不是重复入口", async () => {
  const addedToWrongBook: unknown[] = [];
  const theSession = session();
  const harness = await mount(() => React.createElement(HistorySessionList, {
    sessions: [theSession],
    onRename: () => {},
    onDelete: () => {},
    onAddToWrongBook: (s: any) => addedToWrongBook.push(s),
    addingHistoryId: null,
    isHistoryLinked: () => false,
    onContinue: () => {},
    continuingHistoryId: null,
    focusSessionId: "",
    emptyText: "空",
  }));
  try {
    await harness.click(".msc-history-menu-trigger");
    const addButton = harness.findAll(".msc-action-menu button")
      .find((button) => button.textContent?.includes("存进书本")) as HTMLButtonElement;
    assert.ok(addButton, "未关联时菜单里应该有「存进书本」");
    act(() => { addButton.click(); });
    await harness.rerender();
    assert.deepEqual(addedToWrongBook, [theSession]);
  } finally {
    harness.unmount();
  }

  const linkedHarness = await mount(() => React.createElement(HistorySessionList, {
    sessions: [theSession],
    onRename: () => {},
    onDelete: () => {},
    onAddToWrongBook: (s: any) => addedToWrongBook.push(s),
    addingHistoryId: null,
    isHistoryLinked: () => true,
    onContinue: () => {},
    continuingHistoryId: null,
    focusSessionId: "",
    emptyText: "空",
  }));
  try {
    await linkedHarness.click(".msc-history-menu-trigger");
    const addButtonAfterLink = linkedHarness.findAll(".msc-action-menu button")
      .find((button) => button.textContent?.includes("存进书本"));
    assert.equal(addButtonAfterLink, undefined, "已关联后不应该再出现可点的「存进书本」按钮");
    assert.match(linkedHarness.find(".msc-action-menu").textContent || "", /已存进书本/);
  } finally {
    linkedHarness.unmount();
  }
});

test("⋯ 菜单：点「重命名」切到受控的 InlineRename 编辑态，保存后调用 onRename 并退回卡片态", async () => {
  const renamed: Array<[string, string]> = [];
  const harness = await mount(() => React.createElement(HistorySessionList, {
    sessions: [session({ title: "旧标题" })],
    onRename: async (id: string, title: string) => { renamed.push([id, title]); },
    onDelete: () => {},
    onAddToWrongBook: () => {},
    addingHistoryId: null,
    isHistoryLinked: () => false,
    onContinue: () => {},
    continuingHistoryId: null,
    focusSessionId: "",
    emptyText: "空",
  }));
  try {
    await harness.click(".msc-history-menu-trigger");
    const renameButton = harness.findAll(".msc-action-menu button")
      .find((button) => button.textContent?.includes("重命名")) as HTMLButtonElement;
    assert.ok(renameButton, "菜单里应该有重命名");
    act(() => { renameButton.click(); });
    await harness.rerender();

    assert.equal(harness.findAll(".msc-history-card-open").length, 0, "编辑态时不应该还渲染可点开的卡片按钮");
    const input = harness.find(".msc-inline-rename-input") as HTMLInputElement;
    assert.equal(input.value, "旧标题");
    // React 用自己的 value-tracker 包了原生 setter：直接赋值 input.value 再
    // 触发 input 事件，React 会认为"值没变"而不调用 onChange。要走原生
    // setter 再派发事件，才是真的模拟用户输入。
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    act(() => {
      setValue.call(input, "新标题");
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await harness.rerender();

    const saveButton = harness.find(".msc-inline-rename-action.is-save") as HTMLButtonElement;
    await act(async () => { saveButton.click(); });
    await harness.rerender();

    assert.deepEqual(renamed, [["session-1", "新标题"]]);
    assert.ok(harness.find(".msc-history-card-open"), "保存后应该退回可点开的卡片态");
  } finally {
    harness.unmount();
  }
});


test("cloud-backed summary cards remain clickable for on-demand restore", async () => {
  const continued: unknown[] = [];
  const summary = session({ summaryOnly: true, cloudBody: true, messages: [] });
  const harness = await mount(() => React.createElement(HistorySessionList, {
    sessions: [summary], onContinue: (value: unknown) => continued.push(value), emptyText: "empty",
  }));
  try {
    assert.equal((harness.find(".msc-history-card-open") as HTMLButtonElement).disabled, false);
    await harness.click(".msc-history-card-open");
    assert.deepEqual(continued, [summary]);
  } finally { harness.unmount(); }
});
