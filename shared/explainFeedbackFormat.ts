/**
 * 讲题检查的反馈格式指令（浏览器的讲题页和服务端的老师技能共用，docs/TEACHER_UNIFY_PLAN.md U5）。
 *
 * Phase 6 把它从 App.jsx 原样搬到 explain feature 下面，老师合一 U5 再原样搬到这里。
 * **字符串一个字都没有改**：prompt 属于 AI 语义，只迁移归属。
 */
export const TAKEAWAY_INSTRUCTION = `额外字段 takeaway：一句不超过 30 个字的规律或方法，不写具体数值答案，不写鼓励语；没有可靠总结时省略。next 保持原用途，不能拿 next 充当 takeaway。`;

export const GENERAL_EXPLAIN_FEEDBACK_INSTRUCTION = `请把反馈正文输出为严格 JSON，不要使用 Markdown 代码块：
{"verdict":"总体反馈及最需要改进之处","correct":["讲清楚的点"],"missed":["待补充或待澄清的点"],"next":"下一步修改建议","score":{"earned":0,"total":4}}
correct、missed 是字符串数组。四点对应回应主题、概念清楚、理由有依据、表达连贯；earned 为已达到的维度数。不评价立场是否与你一致，不冒充正式考试评分。依据不足时在 verdict 说明。JSON 之后输出历史标题。`;

export const EXPLAIN_FEEDBACK_INSTRUCTION = `请把检查结果正文输出为一个严格 JSON 对象，不要使用 Markdown 代码块。字段固定为：
{"verdict":"整体结论和最早出错位置","correct":["讲对的点"],"missed":["漏掉的关键点"],"next":"下一步行动建议","score":{"earned":0,"total":4},"annotations":[{"quote":"学生原文中的连续片段","start":0,"end":4,"comment":"针对这段原文的具体批注","kind":"correction"}]}
correct 和 missed 必须是字符串数组；earned 是讲到的关键步骤数，total 固定为 4。annotations 是可选数组，只在能从“我的思路讲解”原文中精确找到连续片段时填写；start/end 是该原文的 JavaScript UTF-16 起止偏移（end 不包含），quote 必须逐字一致，不能改写公式、标点、空格或 emoji。kind 只能是 correction、strength、question、suggestion 之一；不要填写 annotationId、sessionId、explanationMessageId 或 revisionId。无法精确定位就省略该条批注，不能猜范围。JSON 对象之后再按下方要求输出历史标题。` + "\n" + TAKEAWAY_INSTRUCTION;

/** 闲聊学科（general）用另一套更松的反馈格式，和迁移前一致。 */
export function explainFeedbackInstructionFor(subject: string): string {
  return subject === "general"
    ? GENERAL_EXPLAIN_FEEDBACK_INSTRUCTION + "\n" + TAKEAWAY_INSTRUCTION
    : EXPLAIN_FEEDBACK_INSTRUCTION;
}
