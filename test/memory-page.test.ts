import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: MemoryPage } = await vite.ssrLoadModule("/src/memory/MemoryPage.tsx");
test.after(() => vite.close());

const at = "2026-09-19T08:00:00.000Z";
const memory = (id: string, source: "ai" | "user", content: string, extra: Record<string, unknown> = {}) => ({
  id, source, kind: "preference", subject: null, content, evidence: [], createdAt: at, updatedAt: at, lastUsedAt: null, ...extra,
});

const heads = (view: { findAll: (selector: string) => Element[] }) => view.findAll(".msc-memory-block-head") as HTMLButtonElement[];
const headOf = (view: { findAll: (selector: string) => Element[] }, name: string) =>
  heads(view).find((head) => head.querySelector(".msc-memory-block-name")?.textContent === name)!;
const open = async (view: { findAll: (selector: string) => Element[] }, name: string) => {
  await act(async () => { headOf(view, name).click(); });
};

function actions(log: string[]) {
  return {
    add: async (content: string, subject: string | null) => { log.push(`add:${content}:${subject}`); },
    update: async (id: string, content: string) => { log.push(`update:${id}:${content}`); },
    remove: async (id: string) => { log.push(`remove:${id}`); },
    clearAll: async () => { log.push("clearAll"); },
    reload: async () => { log.push("reload"); },
  };
}

test("记忆页：分区分块，每块一行，展开后显示条目、来源链接与用量", async () => {
  const opened: string[] = [];
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [
      memory("m1", "user", "不想用英文术语", { kind: "other", updatedAt: "2026-09-10T00:00:00.000Z" }),
      memory("m2", "ai", "喜欢先看图再看公式", { subject: "physics", evidence: [{ type: "entry", id: "e1" }], updatedAt: "2026-09-19T00:00:00.000Z" }),
      memory("m3", "ai", "期中考试在 11 月", { kind: "goal", evidence: [{ type: "conversation", id: "s1" }], updatedAt: "2026-09-15T00:00:00.000Z" }),
    ] },
    ...actions([]),
    onOpenEntry: (id: string) => opened.push(`entry:${id}`),
    onOpenConversation: (id: string) => opened.push(`conversation:${id}`),
  }));
  try {
    const text = view.container.textContent || "";
    assert.match(text, /已记住 3 \/ 50 条 · 最近更新 2026-09-19/);
    assert.match(text, /老师的记忆/);
    assert.doesNotMatch(text, /我告诉 AI 的|AI 记住的/);
    // 「你」区在前、「学科」区在后；每块一行，折叠时不显示条目。
    assert.deepEqual(heads(view).map((head) => head.querySelector(".msc-memory-block-name")?.textContent), ["背景与目标", "其他", "物理"]);
    assert.deepEqual(view.findAll(".msc-memory-block-summary").map((el) => el.textContent), ["期中考试在 11 月", "不想用英文术语", "喜欢先看图再看公式"]);
    assert.match(view.findAll(".msc-memory-block-date")[2].textContent || "", /^更新于 /);
    assert.equal(view.findAll(".msc-memory-row").length, 0);

    await open(view, "物理");
    const row = view.find(".msc-memory-row");
    assert.equal(view.findAll(".msc-memory-content").map((el) => el.textContent).join(), "喜欢先看图再看公式");
    assert.match(row.textContent || "", /讲解偏好 · 物理 · 加入于 2026-09-19/);
    await open(view, "背景与目标");
    assert.equal(view.findAll(".msc-memory-row").length, 1, "同一时间只展开一块");
    const sources = [view.find(".msc-memory-source") as HTMLButtonElement];
    await open(view, "物理");
    sources.push(view.find(".msc-memory-source") as HTMLButtonElement);
    await act(async () => { sources[1].click(); });
    assert.deepEqual(opened, ["entry:e1"]);
    assert.equal(view.findAll(".msc-btn-primary").length, 1);
  } finally { view.unmount(); }
});

test("记忆页：点块名展开、再点收起，aria-expanded 跟着切换", async () => {
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [memory("m1", "ai", "喜欢先看图"), memory("m2", "ai", "数学题", { subject: "math" })] },
    ...actions([]),
  }));
  try {
    const expanded = () => heads(view).map((head) => head.getAttribute("aria-expanded"));
    assert.deepEqual(expanded(), ["false", "false"]);
    await open(view, "偏好");
    assert.deepEqual(expanded(), ["true", "false"]);
    assert.equal(view.findAll(".msc-memory-row").length, 1);
    await open(view, "数学");
    assert.deepEqual(expanded(), ["false", "true"]);
    await open(view, "数学");
    assert.deepEqual(expanded(), ["false", "false"]);
    assert.equal(view.findAll(".msc-memory-row").length, 0);
  } finally { view.unmount(); }
});

test("记忆页：删掉一块里最后一条，焦点落回分区标题", async () => {
  const log: string[] = [];
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [memory("m1", "ai", "喜欢先看图")] },
    ...actions(log),
  }));
  try {
    await open(view, "偏好");
    await act(async () => { (view.find(".msc-memory-row .msc-btn-text, .msc-memory-row button") as HTMLButtonElement).click(); });
    await act(async () => { (Array.from(window.document.querySelectorAll("[role=menuitem]")).find((el) => el.textContent === "删除") as HTMLElement).click(); });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 10)); });
    assert.deepEqual(log, ["remove:m1"]);
    assert.equal(window.document.activeElement?.id, "memory-you-title");
  } finally { view.unmount(); }
});

test("记忆页：队友区——名单印象与队友范围的学习记忆放在同一位队友的块里", async () => {
  const forgot: string[] = [];
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [
      memory("m1", "user", "老师用的", {}),
      memory("m2", "user", "先让我试一遍", { evidence: [{ type: "conversation", id: "c1", messageId: "x", quote: "我想先试", companionId: "mate-0000a001" }] }),
    ] },
    ...actions([]),
    teammates: [{ id: "mate-0000a001", name: "小林", notes: ["喜欢画图"] }, { id: "mate-0000a002", name: "小乔", notes: [] }],
    onForgetNote: (id: string, index: number) => forgot.push(`${id}:${index}`),
  }));
  try {
    assert.deepEqual(heads(view).map((head) => head.querySelector(".msc-memory-block-name")?.textContent), ["偏好", "小林"], "没有记忆的队友不显示");
    assert.equal(view.findAll(".msc-memory-block-date")[1].textContent, "");
    await open(view, "偏好");
    assert.equal(view.findAll(".msc-memory-content").map((el) => el.textContent).join(), "老师用的", "队友范围的不进老师区");
    await open(view, "小林");
    assert.equal(view.findAll(".msc-memory-content").map((el) => el.textContent).join(), "先让我试一遍");
    assert.match(view.container.textContent || "", /我想先试/);
    assert.match(view.container.textContent || "", /喜欢画图/);
    await view.click("button[aria-label='删除：喜欢画图']");
    assert.deepEqual(forgot, ["mate-0000a001:0"]);
  } finally { view.unmount(); }
});

test("记忆页：所有队友都没有记忆时显示空提示；可以放开关的位置在说明下面", async () => {
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [] },
    ...actions([]), teammates: [{ id: "mate-0000a001", name: "小林", notes: [] }],
    settings: React.createElement("div", { id: "settings-slot" }, "开关"),
  }));
  try {
    assert.match(view.container.textContent || "", /队友们还没有记下什么/);
    const intro = view.find(".msc-memory-intro"), slot = view.find("#settings-slot");
    assert.ok(intro.compareDocumentPosition(slot) & window.Node.DOCUMENT_POSITION_FOLLOWING);
  } finally { view.unmount(); }
});

test("记忆页：输入框直接添加，清空输入；全部清除需要二次确认", async () => {
  const log: string[] = [];
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [memory("m1", "ai", "喜欢先看图")] },
    ...actions(log),
  }));
  try {
    const input = view.find("#memory-add-content") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "讲题时请先画图");
      input.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await view.click(".msc-memory-addbar button[type=submit]");
    assert.deepEqual(log, ["add:讲题时请先画图:null"]);
    assert.equal((view.find("#memory-add-content") as HTMLInputElement).value, "");

    await view.click(".msc-memory-footer .msc-btn-text");
    assert.match(view.find(".msc-memory-confirm").textContent || "", /确定清除全部 1 条记忆/);
    await view.click(".msc-memory-confirm .msc-btn-danger");
    assert.deepEqual(log, ["add:讲题时请先画图:null", "clearAll"]);
  } finally { view.unmount(); }
});

test("记忆页：到达上限时新增按钮不可用，并说明原因", async () => {
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 1, writable: true, memories: [memory("m1", "ai", "一条")] },
    ...actions([]),
  }));
  try {
    assert.equal((view.find(".msc-memory-addbar .msc-btn-primary") as HTMLButtonElement).disabled, true);
    assert.match(view.container.textContent || "", /已达到 1 条上限/);
  } finally { view.unmount(); }
});

test("记忆页：免费账号看到升级说明；降级账号仍能查看、删除，不能新增或编辑", async () => {
  let subscription = 0;
  const free = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 0, writable: false, memories: [] },
    ...actions([]),
    onOpenSubscription: () => { subscription += 1; },
  }));
  try {
    assert.match(free.container.textContent || "", /当前账号暂未开放学习记忆/);
    assert.equal(free.findAll(".msc-btn-primary").length, 0);
    assert.equal(free.findAll(".msc-memory-group").length, 0);
    assert.equal(free.findAll(".msc-memory-addbar").length, 0);
    await free.click(".msc-memory-plan .msc-btn-secondary");
    assert.equal(subscription, 1);
  } finally { free.unmount(); }

  const downgraded = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 0, writable: false, memories: [memory("m1", "ai", "旧记忆")] },
    ...actions([]),
  }));
  try {
    assert.match(downgraded.container.textContent || "", /已有的内容仍可查看和删除/);
    assert.equal(downgraded.findAll(".msc-btn-primary").length, 0);
    assert.match(downgraded.container.textContent || "", /旧记忆/);
    assert.ok(downgraded.find(".msc-memory-footer"), "仍可全部清除");
  } finally { downgraded.unmount(); }
});

test("记忆页：未开放、读取失败两种状态", async () => {
  const disabled = await mount(() => React.createElement(MemoryPage, { state: { status: "disabled" }, ...actions([]) }));
  try { assert.match(disabled.container.textContent || "", /暂未开放/); } finally { disabled.unmount(); }
  const log: string[] = [];
  const failed = await mount(() => React.createElement(MemoryPage, { state: { status: "error", message: "x" }, ...actions(log) }));
  try {
    assert.match(failed.container.textContent || "", /读取失败/);
    await failed.click(".msc-btn-secondary");
    assert.deepEqual(log, ["reload"]);
  } finally { failed.unmount(); }
});

test("记忆页：加入时间与更新时间——没改过只显示加入于，改过再显示更新于", async () => {
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [
      memory("m1", "user", "没改过", { kind: "other", createdAt: "2026-09-01T08:00:00.000Z", updatedAt: "2026-09-01T08:00:00.000Z" }),
      memory("m2", "ai", "改过", { kind: "goal", createdAt: "2026-09-02T08:00:00.000Z", updatedAt: "2026-09-18T08:00:00.000Z" }),
    ] },
    ...actions([]),
  }));
  try {
    await open(view, "背景与目标");
    const goal = view.find(".msc-memory-row").textContent || "";
    await open(view, "其他");
    const other = view.find(".msc-memory-row").textContent || "";
    assert.match(goal, /目标 · 加入于 2026-09-02 · 更新于 2026-09-18/);
    assert.match(other, /加入于 2026-09-01/);
    assert.doesNotMatch(other, /更新于/);
    assert.match(view.container.textContent || "", /已记住 2 \/ 50 条 · 最近更新 2026-09-18/);
  } finally { view.unmount(); }
});

test("记忆页：显示相处记忆对应的 AI 队友与用户确认原话", async () => {
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [memory("m1", "user", "先让我试一遍", {
      evidence: [{ type: "conversation", id: "classroom-0123456789abcdef0123456789abcdef", messageId: "msg-user-1", quote: "我想先自己试一遍。", companionId: "mate-0000a001" }],
    })] },
    ...actions([]),
  }));
  try {
    await open(view, "AI 队友");
    const row = view.find(".msc-memory-row");
    assert.match(row.textContent || "", /相处对象：AI 队友/);
    assert.match(row.textContent || "", /我想先自己试一遍。/);
  } finally { view.unmount(); }
});

test("记忆页：显示 AI 老师独立的相处范围和原话", async () => {
  const view = await mount(() => React.createElement(MemoryPage, {
    state: { status: "ready", limit: 50, writable: true, memories: [memory("teacher-memory", "user", "先确认题目要求", {
      evidence: [{ type: "conversation", id: "classroom-0123456789abcdef0123456789abcdef", messageId: "msg-user-2", quote: "我希望老师先确认题目要求。", companionId: "teacher" }],
    })] },
    ...actions([]),
  }));
  try {
    await open(view, "偏好");
    const row = view.find(".msc-memory-row");
    assert.match(row.textContent || "", /相处对象：老师/);
    assert.match(row.textContent || "", /我希望老师先确认题目要求。/);
  } finally { view.unmount(); }
});
