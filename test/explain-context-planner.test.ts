import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFollowUpContextMessages,
  dedupeAnnotationCandidates,
  dedupeTextPoints,
  fitTextWithinTokenBudget,
  parseAggregateFeedbackJson,
  parseChunkFeedbackJson,
  planExplainCheck,
  remapChunkAnnotations,
  splitExplanationIntoChunks,
} from "../src/explain/contextPlanner.ts";
import { estimateTextTokens } from "../shared/textTokenEstimate.ts";

const feedbackInstruction = "反馈协议";
const titleInstruction = "标题协议";

test("token 估算：CJK 按 1 token/字，长英文文本比等长中文估得更省 token", () => {
  const cjk = "这是一段完全由汉字组成的讲解文字用于测试估算".repeat(5);
  const latin = "This is a long English explanation used only for testing the estimator".repeat(5);
  assert.equal(estimateTextTokens(cjk), Array.from(cjk).length);
  assert.ok(estimateTextTokens(latin) < latin.length);
  assert.ok(estimateTextTokens("") === 0);
});

test("30k 字左右的讲解只要 token 预算 fits，就完整进入单次 direct 请求", () => {
  const explanation = "学生讲解".repeat(7_500); // 30,000 个汉字
  const plan = planExplainCheck({
    problem: "题目",
    explanation,
    historyReference: "",
    stuckPoint: "",
    imageCount: 0,
    feedbackInstruction,
    titleInstruction,
  });
  assert.equal(plan.mode, "direct");
  if (plan.mode !== "direct") return;
  assert.ok(plan.prompt.includes(explanation));
});

test("讲解原文远超单次预算时自动进入分段路径，且分段严格覆盖全文、不遗漏中间内容", () => {
  // 每个汉字约 1 token；200,000 行、约 290 万字远超真实 1M 容量，一定会被分段。
  const explanation = Array.from({ length: 200_000 }, (_, index) => `第${index}句话讲解内容。`).join("\n");
  const plan = planExplainCheck({
    problem: "题目",
    explanation,
    historyReference: "参考记录".repeat(50),
    stuckPoint: "卡点",
    imageCount: 0,
    feedbackInstruction,
    titleInstruction,
  });
  assert.equal(plan.mode, "chunked");
  if (plan.mode !== "chunked") return;
  assert.ok(plan.segments.length > 1, "确实需要分成多段");

  // 关键不变量：按顺序拼接每段的 text，必须与原文逐字相同——不允许丢字、
  // 重复字或改写。
  const reconstructed = plan.segments.map((segment) => segment.text).join("");
  assert.equal(reconstructed, explanation);

  // 偏移必须严格递增、首尾相接，不重叠、不留空隙。
  let cursor = 0;
  for (const segment of plan.segments) {
    assert.equal(segment.startOffset, cursor);
    assert.equal(segment.endOffset - segment.startOffset, segment.text.length);
    cursor = segment.endOffset;
  }
  assert.equal(cursor, explanation.length);

  // 每段自己的 total/index 元数据要一致。
  plan.segments.forEach((segment, index) => {
    assert.equal(segment.index, index);
    assert.equal(segment.total, plan.segments.length);
  });
});

test("分段边界不会切在代理对（emoji）或数学片段中间", () => {
  const paragraph = `这是很长的一段话，里面有一个 emoji 😀 和一个公式 $x_1 + x_2 = 10$，需要反复出现很多次才能撑到分段预算。`;
  const explanation = Array.from({ length: 3_000 }, () => paragraph).join("\n\n");
  const chunks = splitExplanationIntoChunks(explanation, 2_000);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    // 代理对不会被切开：高位代理不会落在某一段的最后一个字符。
    const lastCode = chunk.text.charCodeAt(chunk.text.length - 1);
    assert.ok(!(lastCode >= 0xd800 && lastCode <= 0xdbff), "不能在代理对高位处切断");
    // 每一段内部，$...$ 数学片段必须成对出现，不会被切成半个公式。
    const dollarCount = (chunk.text.match(/\$/g) || []).length;
    assert.equal(dollarCount % 2, 0, "数学片段的 $ 定界符必须成对出现在同一段里");
  }
  assert.equal(chunks.map((chunk) => chunk.text).join(""), explanation);
});

test("分段结果换算回全文坐标：quote 必须与全文该坐标处严格一致", () => {
  const explanation = "先证明全等，再算面积。".repeat(2000);
  const chunks = splitExplanationIntoChunks(explanation, 300);
  assert.ok(chunks.length > 1);
  const segment = { startOffset: chunks[1].startOffset, text: chunks[1].text };
  const localQuote = segment.text.slice(2, 6);
  const remapped = remapChunkAnnotations(
    [{ quote: localQuote, start: 2, end: 6, comment: "示例批注", kind: "strength" }],
    segment,
  );
  assert.equal(remapped.length, 1);
  assert.equal(remapped[0].start, segment.startOffset + 2);
  assert.equal(remapped[0].end, segment.startOffset + 6);
  assert.equal(explanation.slice(remapped[0].start as number, remapped[0].end as number), localQuote);

  // 坐标或 quote 对不上这一段原文的候选必须被丢弃，不能带着错误坐标混进结果。
  const bogus = remapChunkAnnotations(
    [{ quote: "对不上的引用", start: 0, end: 3, comment: "x" }],
    segment,
  );
  assert.equal(bogus.length, 0);
});

test("跨段去重：完全相同的 (start,end,comment) 只保留一条", () => {
  const deduped = dedupeAnnotationCandidates([
    { quote: "a", start: 0, end: 1, comment: "同一条" },
    { quote: "a", start: 0, end: 1, comment: "同一条" },
    { quote: "b", start: 1, end: 2, comment: "不同的一条" },
  ]);
  assert.equal(deduped.length, 2);
});

test("跨段去重的要点列表保持首次出现顺序，忽略空白和重复", () => {
  const points = dedupeTextPoints(["用了勾股定理", "  ", "用了勾股定理", "漏了单位", 42 as any]);
  assert.deepEqual(points, ["用了勾股定理", "漏了单位"]);
});

test("分段响应解析：正常按协议只返回 correct/missed/annotations，不含 verdict/score", () => {
  const parsed = parseChunkFeedbackJson(JSON.stringify({
    correct: ["这一步对了"],
    missed: ["漏了一个条件"],
    annotations: [{ quote: "条件", start: 0, end: 2, comment: "补充说明" }],
  }));
  assert.deepEqual(parsed.correct, ["这一步对了"]);
  assert.deepEqual(parsed.missed, ["漏了一个条件"]);
  assert.equal(parsed.annotationCandidates.length, 1);
});

test("分段/汇总响应解析对格式错误容错，不抛错、只降级为空结果", () => {
  assert.deepEqual(parseChunkFeedbackJson("这不是 JSON"), { correct: [], missed: [], annotationCandidates: [] });
  assert.deepEqual(parseChunkFeedbackJson(undefined), { correct: [], missed: [], annotationCandidates: [] });
  const aggregate = parseAggregateFeedbackJson("```json\n{\"verdict\":\"整体不错\",\"score\":{\"earned\":3,\"total\":4}}\n```");
  assert.equal(aggregate.verdict, "整体不错");
  assert.deepEqual(aggregate.score, { earned: 3, total: 4 });
});

test("fitTextWithinTokenBudget：放得下就不裁剪，放不下按预算裁剪并如实报告省略字数", () => {
  const short = fitTextWithinTokenBudget("短历史参考", 1_000);
  assert.equal(short.omittedCharacters, 0);
  assert.equal(short.text, "短历史参考");

  const long = fitTextWithinTokenBudget("很长的历史参考".repeat(2_000), 100);
  assert.ok(long.omittedCharacters > 0);
  assert.match(long.text, /中间内容已省略/);
  assert.ok(estimateTextTokens(long.text) <= 110); // 允许 marker 本身的少量误差
});

test("追问 Context Builder：极大量追问后，发给模型的内容仍然远小于原文总量，且不修改传入的原始消息", () => {
  // 真实容量是 1M token 级别，要让"压缩摘要"真的触发，追问总量必须明显
  // 超过这个量级——否则全部原文都放得下，也就没有什么好测的。
  const priorMessages = Array.from({ length: 1_500 }, (_, index) => ([
    { role: "user", displayText: `第 ${index} 次追问，内容比较长`.repeat(150) },
    { role: "assistant", displayText: `第 ${index} 次回复，内容也比较长`.repeat(150) },
  ])).flat();
  const snapshotBefore = JSON.stringify(priorMessages);
  const rawTotalTokens = priorMessages.reduce(
    (sum, message) => sum + estimateTextTokens(message.displayText),
    0,
  );

  const { apiMessages, digestedTurnCount } = buildFollowUpContextMessages({
    problem: "题目",
    explanation: "原始讲解".repeat(500),
    feedbackForHistory: "结论：整体思路正确。",
    priorMessages,
    imageCount: 0,
  });

  // 传入的原始消息数组必须原封不动（canonical 历史不受影响）。
  assert.equal(JSON.stringify(priorMessages), snapshotBefore);

  assert.ok(digestedTurnCount > 0, "这么多轮追问历史应该有一部分被压缩为摘要");
  const totalTokens = apiMessages.reduce((sum, message) => sum + estimateTextTokens(String(message.content)), 0);
  // 不跟某个具体容量常量比较（那样测试会随常量调整而失真）：只验证
  // "压缩确实生效"这件事本身——发给模型的总量应该远小于全部原文的总量。
  assert.ok(totalTokens < rawTotalTokens * 0.3, "压缩后的总量应该明显小于压缩前的原文总量");

  // 最后一条（本次刚提交的问题）永远逐字保留，不会被压进摘要。
  const lastOriginal = priorMessages[priorMessages.length - 1];
  const lastSent = apiMessages[apiMessages.length - 1];
  assert.equal(lastSent.content, lastOriginal.displayText);
});

test("追问 Context Builder：轮次不多时不需要摘要，全部逐字带上", () => {
  const priorMessages = [
    { role: "user", displayText: "这道题我理解成了另一种情况" },
    { role: "assistant", displayText: "先确认一下你说的另一种情况具体是什么" },
    { role: "user", displayText: "就是把已知条件反过来了" },
  ];
  const { apiMessages, digestedTurnCount } = buildFollowUpContextMessages({
    problem: "题目",
    explanation: "简短讲解",
    feedbackForHistory: "结论：基本正确。",
    priorMessages,
    imageCount: 0,
  });
  assert.equal(digestedTurnCount, 0);
  // 三轮追问原文都应该能在发送内容里逐字找到。
  const joined = apiMessages.map((message) => message.content).join("\n");
  for (const turn of priorMessages) {
    assert.ok(joined.includes(turn.displayText));
  }
});

test("budgetScale 收紧可用预算：同样的讲解，scale 越小越容易/越早触发分段", () => {
  // 这段讲解在 scale=1（真实 1M 容量）时应该完全放得下（direct）；
  // 用更小的 scale 模拟"上一次撞到 provider_context_overflow 后收紧预算
  // 重规划"，同一段讲解应该被迫切成分段，且段数随 scale 变小而增多。
  const explanation = Array.from({ length: 6_000 }, (_, index) => `第${index}句讲解内容。`).join("\n");
  const baseline = planExplainCheck({
    problem: "题目",
    explanation,
    historyReference: "",
    stuckPoint: "",
    imageCount: 0,
    feedbackInstruction,
    titleInstruction,
  });
  assert.equal(baseline.mode, "direct", "真实 1M 容量下这段讲解应该完全放得下");

  const shrunk = planExplainCheck({
    problem: "题目",
    explanation,
    historyReference: "",
    stuckPoint: "",
    imageCount: 0,
    feedbackInstruction,
    titleInstruction,
    budgetScale: 0.02,
  });
  assert.equal(shrunk.mode, "chunked", "大幅收紧预算后，同一段讲解必须被迫分段");
  if (shrunk.mode !== "chunked") return;
  assert.ok(shrunk.segments.length > 1);
  // 收紧到更小的 scale，分段数量只会更多或相同，不会变少。
  const shrunkMore = planExplainCheck({
    problem: "题目",
    explanation,
    historyReference: "",
    stuckPoint: "",
    imageCount: 0,
    feedbackInstruction,
    titleInstruction,
    budgetScale: 0.01,
  });
  assert.equal(shrunkMore.mode, "chunked");
  if (shrunkMore.mode !== "chunked") return;
  assert.ok(shrunkMore.segments.length >= shrunk.segments.length);
});
