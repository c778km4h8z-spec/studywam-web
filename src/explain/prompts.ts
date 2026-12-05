import { EXPLAIN_FEEDBACK_INSTRUCTION, TAKEAWAY_INSTRUCTION, explainFeedbackInstructionFor } from "../../shared/explainFeedbackFormat.ts";

/** 反馈格式指令已搬到 shared/explainFeedbackFormat.ts（服务端的老师技能也用它）；这里保留原来的导出名。 */
export { EXPLAIN_FEEDBACK_INSTRUCTION, TAKEAWAY_INSTRUCTION, explainFeedbackInstructionFor };

/**
 * 分段检查（Context Planner 的 chunked 分支）用的指令：只要这一段的
 * correct/missed/annotations，不要 verdict/score——那两项属于整篇讲解的
 * 整体判断，只能在看完全部分段之后的汇总请求里给出，单段模型看不到全貌，
 * 不该被要求给一个它无法负责的整体结论或打分。
 */
export const EXPLAIN_CHUNK_FEEDBACK_INSTRUCTION = `请把这一段的检查结果输出为一个严格 JSON 对象，不要使用 Markdown 代码块，不要输出 verdict 或 score（这两项由系统在看完所有分段后统一给出）。字段固定为：
{"correct":["这一段里讲对的点"],"missed":["这一段里漏掉的关键点"],"annotations":[{"quote":"本段原文中的连续片段","start":0,"end":4,"comment":"针对这段原文的具体批注","kind":"correction"}]}
correct 和 missed 必须是字符串数组，只描述这一段内容，不要复述其他段。annotations 是可选数组，只在能从"本段学生原文"里精确找到连续片段时填写；start/end 是这一段原文（不是全文）的 JavaScript UTF-16 起止偏移，quote 必须逐字一致，不能改写公式、标点、空格或 emoji；kind 只能是 correction、strength、question、suggestion 之一。这一段如果只是上一段的延续、看不出独立的对错点，correct/missed 可以是空数组，不要为了凑内容编造。`;

/**
 * 汇总请求用的指令：只给整体 verdict/correct/missed/score/next，不再要求
 * annotations——批注的坐标已经由代码从各分段结果换算、去重完成，让模型在
 * 这里重新猜一次全文坐标只会引入新的错位风险（这正是本次要修的问题之一）。
 */
export const EXPLAIN_AGGREGATE_FEEDBACK_INSTRUCTION = `这道题的讲解已经分段检查过，请你把所有分段的发现综合成一次完整反馈，输出为一个严格 JSON 对象，不要使用 Markdown 代码块，不要输出 annotations 字段。字段固定为：
{"verdict":"整体结论和最早出错位置","correct":["讲对的点"],"missed":["漏掉的关键点"],"next":"下一步行动建议","score":{"earned":0,"total":4}}
correct 和 missed 必须是字符串数组，可以在各分段发现的基础上合并、去重、重新表述得更连贯，但不要凭空新增分段里完全没有出现过的点；earned 是讲到的关键步骤数，total 固定为 4。JSON 对象之后再按下方要求输出历史标题。` + "\n" + TAKEAWAY_INSTRUCTION;
