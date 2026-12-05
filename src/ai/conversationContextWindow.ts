import { estimateTextTokens } from "../../shared/textTokenEstimate.ts";
import {
  DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS,
  DEEPSEEK_FLASH_CONTEXT_SAFETY_MARGIN_TOKENS,
  DEEPSEEK_FLASH_MAX_OUTPUT_TOKENS,
  DEEPSEEK_IMAGE_CONTEXT_TOKENS,
} from "../../shared/deepseekModels.ts";

/**
 * History = continuation：打开一条历史会话要恢复**完整**的原始对话，追问
 * 也永远 append 到同一条会话里——这两点已经是既有实现（resumeHistorySession /
 * useChatThread.resume 都直接 setConversation(全部消息)）。
 *
 * 但"UI 历史完整"不等于"每次发给 provider 的请求都要带上全部历史"：
 * 一条被恢复的老会话可能已经攒了几十轮，如果每次追问都把全部原文一字不差
 * 地塞进 apiMessages，请求体和费用都会随着会话变长而不受控地增长，而且这
 * 完全不需要——模型只需要"最近发生了什么"就能继续对话，不需要在每一次
 * 请求里都重新读一遍开头。
 *
 * 这里只做一件事：从**完整**的 canonical 对话（前面已经 map 成
 * {role, apiContent} 的顺序数组）里，按 token 预算从最新一条往回取整条
 * 消息，从不拆开某一条消息内部的文字（跟讲题检查 Context Planner 的分块
 * 完全是两回事——那边处理的是单条巨大文本，这里处理的是很多条完整的消息）。
 * 被这个函数删掉的旧消息只是从"这一次请求"里被拿掉，canonical 的
 * conversation/History 存储和 UI 转录完全不受影响，下一次请求会重新从头
 * 计算一遍窗口。
 */

/*
 * 这个预留必须是模型真实的最大输出上限（DEEPSEEK_FLASH_MAX_OUTPUT_TOKENS），
 * 不能是一个"看起来留了一点余地、实际起不到作用"的小数字。
 *
 * 输入和输出共享同一个 1,048,576 token 的窗口（不是两个独立配额）：如果这里
 * 只留一个小数字（比如几千 token），那"输入占满预算 + 模型这次回复恰好比较
 * 长"就会让 输入+输出 的真实总量反过来超过窗口——而这条路径又没有像讲题
 * 检查 Context Planner 那样的"撞限后局部重新分段再试"的恢复机制，一旦发生
 * 就会卡在一个不会自己变好的重试死循环里（同一个窗口函数、同一个预算，
 * 重试只会算出一模一样的结果）。
 *
 * 用满额上限做预留，换来的是一个不需要额外重试逻辑就能证明成立的硬保证：
 * 只要 windowConversationForRequest 的输出在预算内，输入 + 模型可能给出的
 * 最长回复，加起来也絶不会超过窗口。代价是历史窗口变小（大约还剩 65 万
 * token 左右），但对这个应用里的做题/聊天对话来说依然远超真实需要。
 */
const CONVERSATION_SYSTEM_PROMPT_RESERVE_TOKENS = 1_500;

export const CONVERSATION_REQUEST_TOKEN_BUDGET =
  DEEPSEEK_FLASH_CONTEXT_WINDOW_TOKENS
  - DEEPSEEK_FLASH_MAX_OUTPUT_TOKENS
  - DEEPSEEK_FLASH_CONTEXT_SAFETY_MARGIN_TOKENS
  - CONVERSATION_SYSTEM_PROMPT_RESERVE_TOKENS;

type ApiContentBlock = { type?: string; text?: unknown };
type ApiMessage = { role: string; content: unknown };

function estimateMessageTokens(message: ApiMessage): number {
  const content = message?.content;
  if (Array.isArray(content)) {
    return (content as ApiContentBlock[]).reduce((total, block) => {
      if (block?.type === "image") return total + DEEPSEEK_IMAGE_CONTEXT_TOKENS;
      if (typeof block?.text === "string") return total + estimateTextTokens(block.text);
      return total;
    }, 0);
  }
  return estimateTextTokens(content);
}

/**
 * `budgetTokens` 默认取真实的 DeepSeek 容量常量；测试用小预算注入验证窗口
 * 逻辑本身，不需要构造真的接近 1M token 的消息去撑爆窗口。
 *
 * 最新一条消息（本轮真正要发的那条）永远保留，即使它单条就超预算——这里
 * 只负责"从更早的历史里省一点"，没有责任、也没有能力拒绝发送当前这一轮。
 */
export function windowConversationForRequest<T extends ApiMessage>(
  messages: readonly T[],
  budgetTokens: number = CONVERSATION_REQUEST_TOKEN_BUDGET,
): T[] {
  if (!Array.isArray(messages) || messages.length <= 1) return [...messages];
  let used = 0;
  let firstIncludedIndex = messages.length;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const cost = estimateMessageTokens(messages[index]);
    if (index !== messages.length - 1 && used + cost > budgetTokens) break;
    used += cost;
    firstIncludedIndex = index;
  }
  return messages.slice(firstIncludedIndex);
}
