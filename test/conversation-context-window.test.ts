import test from "node:test";
import assert from "node:assert/strict";
import {
  windowConversationForRequest,
  CONVERSATION_REQUEST_TOKEN_BUDGET,
} from "../src/ai/conversationContextWindow.ts";
import {
  DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS,
  DEEPSEEK_FLASH_MAX_OUTPUT_TOKENS,
  DEEPSEEK_IMAGE_CONTEXT_TOKENS,
} from "../shared/deepseekModels.ts";
import { estimateTextTokens } from "../shared/textTokenEstimate.ts";

/*
 * P3：History = continuation 要求"UI 历史完整"和"发给 provider 的 context"
 * 分离——恢复一条老会话之后继续追问，不能让请求体跟着会话长度无限增长。
 * 这里只测这一个纯函数：真正接线到 useSolveSession/useChatThread 的地方
 * 只是把 base.map(...) 的结果传进来，接线本身不需要重复测。
 */

function userMsg(text: string) {
  return { role: "user", content: text };
}
function assistantMsg(text: string) {
  return { role: "assistant", content: text };
}
function imageMsg(count: number, caption = "") {
  return {
    role: "user",
    content: [
      ...Array.from({ length: count }, () => ({ type: "image", source: {} })),
      { type: "text", text: caption },
    ],
  };
}

test("默认预算远大于一条正常长度的会话：完整保留，不做任何裁剪", () => {
  const messages = Array.from({ length: 30 }, (_, i) => (
    i % 2 === 0 ? userMsg(`第 ${i} 轮学生的话`) : assistantMsg(`第 ${i} 轮 AI 的话`)
  ));
  const windowed = windowConversationForRequest(messages);
  assert.equal(windowed.length, messages.length);
  assert.deepEqual(windowed, messages);
});

test("小预算下只保留最近能装下的整条消息，旧的从这次请求里被拿掉（不是从 canonical 数据里删）", () => {
  const messages = [
    userMsg("第一题：" + "很长的题目".repeat(50)),
    assistantMsg("第一步提示：" + "分析".repeat(50)),
    userMsg("第二轮追问：" + "继续".repeat(50)),
    assistantMsg("第二步提示：" + "继续分析".repeat(50)),
    userMsg("最新一条追问，这条必须在"),
  ];
  const costs = messages.map((m) => estimateTextTokens(m.content as string));
  // 预算刚好够装下最后两条，装不下第三条。
  const budget = costs[4] + costs[3] + 5;
  const windowed = windowConversationForRequest(messages, budget);
  assert.equal(windowed.length, 2);
  assert.equal(windowed[0].content, messages[3].content);
  assert.equal(windowed[1].content, messages[4].content);
});

test("最新一条消息永远保留，即使它单条就超过预算——窗口只负责省旧的，不负责拒绝当前这一轮", () => {
  const messages = [
    userMsg("旧的一条"),
    assistantMsg("旧的回复"),
    userMsg("很长很长的最新一条".repeat(500)),
  ];
  const windowed = windowConversationForRequest(messages, 10);
  assert.equal(windowed.length, 1);
  assert.equal(windowed[0].content, messages[2].content);
});

test("图片按官方文档的固定 token 数计入预算，不看图片实际字节大小", () => {
  const messages = [
    imageMsg(4),
    userMsg("最新一条追问"),
  ];
  const budget = estimateTextTokens("最新一条追问") + DEEPSEEK_IMAGE_CONTEXT_TOKENS * 4 - 1;
  const windowed = windowConversationForRequest(messages, budget);
  // 预算比"最新一条 + 4 张图片"少 1 个 token，四张图片那条应该被拿掉。
  assert.equal(windowed.length, 1);
  assert.equal(windowed[0], messages[1]);

  const enoughBudget = budget + 1;
  const windowedWithEnough = windowConversationForRequest(messages, enoughBudget);
  assert.equal(windowedWithEnough.length, 2);
});

test("默认预算给输出留的是模型真实的满额上限，不是一个不起作用的小数字", () => {
  assert.ok(CONVERSATION_REQUEST_TOKEN_BUDGET > 0);
  assert.ok(CONVERSATION_REQUEST_TOKEN_BUDGET < DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS);
  /*
   * 输入和输出共享同一个窗口。这里的窗口函数没有"撞限后局部重新分段再试"
   * 的恢复机制（那是讲题检查 Context Planner 的事）——如果输出预留只是一个
   * 意思意思的小数字，"窗口塞满预算 + 这次回复恰好比较长"就会让 输入+输出
   * 真实超过窗口，而且重试只会算出一模一样的结果，卡在一个不会自己变好的
   * 死循环里。预留必须 ≥ 模型真实的最大输出上限，这样"输入在预算内 + 模型
   * 给出的最长回复"加起来才有数学上的保证，不会超过窗口。
   */
  const reserved = DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS - CONVERSATION_REQUEST_TOKEN_BUDGET;
  assert.ok(
    reserved >= DEEPSEEK_FLASH_MAX_OUTPUT_TOKENS,
    "预留的量必须至少覆盖模型的满额输出上限，否则不是真的安全",
  );
  // 系统提示 + 安全边际这两项额外预留本身应该很小，不能借着"反正预留很大"
  // 就顺便藏一个夸张的数字进去。
  const extraBeyondMaxOutput = reserved - DEEPSEEK_FLASH_MAX_OUTPUT_TOKENS;
  assert.ok(extraBeyondMaxOutput > 0 && extraBeyondMaxOutput < 10_000);
});

test("空数组和单条消息原样返回，不触发窗口逻辑", () => {
  assert.deepEqual(windowConversationForRequest([]), []);
  const single = [userMsg("只有一条")];
  assert.deepEqual(windowConversationForRequest(single, 1), single);
});
