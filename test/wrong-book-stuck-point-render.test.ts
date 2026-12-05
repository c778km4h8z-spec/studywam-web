import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

const { default: WrongBookStuckPoint } = await vite.ssrLoadModule(
  "/src/wrongBook/WrongBookStuckPoint.tsx",
);

test.after(async () => {
  await vite.close();
});

const reliableAiPoint = {
  text: "代入 $y=0$ 后不知道下一步",
  source: "ai",
  confirmed: false,
  evidenceMessageId: "msg-1700000000000-answer",
  contentRevision: "rev-answer",
};

async function clickButton(view: Awaited<ReturnType<typeof mount>>, label: string) {
  const button = view.findAll("button").find((item) => item.textContent?.includes(label));
  assert.ok(button, `找不到按钮：${label}`);
  await act(async () => {
    button.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

async function changeTextarea(view: Awaited<ReturnType<typeof mount>>, value: string) {
  const textarea = view.find("textarea") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  assert.ok(setter, "JSDOM 应提供 textarea.value setter");
  await act(async () => {
    setter.call(textarea, value);
    textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

test("W05 卡点组件：可靠 AI 建议可确认和清除，回调绑定当前条目", async () => {
  const calls: Array<[string, string]> = [];
  let entry = { id: "entry-1", stuckPoint: reliableAiPoint };
  const view = await mount(() => React.createElement(WrongBookStuckPoint, {
    entry,
    onSave: (id: string, text: string) => calls.push([id, text]),
    onConfirm: (id: string) => calls.push(["confirm", id]),
    onClear: (id: string) => calls.push(["clear", id]),
  }));

  assert.match(view.html(), /没想通的地方：/);
  assert.match(view.html(), /AI 建议/);
  await clickButton(view, "确认这一步");
  assert.deepEqual(calls.at(-1), ["confirm", "entry-1"]);

  entry = {
    id: "entry-1",
    stuckPoint: { ...reliableAiPoint, confirmed: true },
  };
  await view.rerender();
  assert.match(view.html(), /你确认的 AI 建议/);
  assert.doesNotMatch(view.html(), /确认这一步/);

  await clickButton(view, "清除这一步");
  assert.deepEqual(calls.at(-1), ["clear", "entry-1"]);
  view.unmount();
});

test("W05 卡点组件：没有可靠引用的旧 AI 建议只给解释，不冒充卡点", async () => {
  const view = await mount(() => React.createElement(WrongBookStuckPoint, {
    entry: {
      id: "entry-legacy",
      stuckPoint: { text: "旧记录", source: "ai", confirmed: true },
    },
    onSave: () => {},
  }));

  assert.doesNotMatch(view.html(), /没想通的地方：/);
  assert.match(view.html(), /缺少可核对的回答依据/);
  assert.match(view.html(), /记录没想通的地方/);
  view.unmount();
});

test("W05 卡点组件：保存失败保留编辑态和原草稿，可重试", async () => {
  let attempts = 0;
  const view = await mount(() => React.createElement(WrongBookStuckPoint, {
    entry: { id: "entry-2", stuckPoint: reliableAiPoint },
    onSave: async () => {
      attempts += 1;
      throw new Error("本地存储暂时无法写入");
    },
  }));

  await clickButton(view, "编辑这一步");
  await changeTextarea(view, "我卡在矩阵第二行");
  await clickButton(view, "保存这一步");

  assert.equal(attempts, 1);
  assert.ok(view.find("textarea"), "保存失败后编辑框不能消失");
  assert.equal((view.find("textarea") as HTMLTextAreaElement).value, "我卡在矩阵第二行");
  assert.match(view.html(), /本地存储暂时无法写入/);
  view.unmount();
});
