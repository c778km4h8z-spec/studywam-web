import { readAppFile, readAppHostSources, readSource } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  buildExplainHistoryMessages,
  buildExplainHistorySession,
} from "../src/explain/explainHistory.ts";
import {
  EXPLAIN_FEEDBACK_INSTRUCTION,
  TAKEAWAY_INSTRUCTION,
  explainFeedbackInstructionFor,
} from "../src/explain/prompts.ts";
import { GENERAL_EXPLAIN_FEEDBACK_INSTRUCTION } from "../src/solve/generalConversation.ts";
import { explainTargetKey } from "../src/explain/explainContext.ts";

const read = (relative: string) => readFile(new URL(relative, import.meta.url), "utf8");

/** 结构断言只看代码，注释里出现的写法不算数。 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const session = {
  id: "explain-1",
  createdAt: "2026-09-01T00:00:00.000Z",
  problem: "求导数",
  title: "导数检查",
};

test("initial feedback history diagrams retain completed supplement evidence only", () => {
  const spec = { schemaVersion: 1, type: "plot", title: "Check the work", alt: "Compare the expressions.", x: [0, 1],
    fns: ["x^2", "x^3", "x^4", "x^5"].map(expr => ({ expr, label: expr, role: "student" })) };
  const explanation = "I started with x^2.";
  const messages = buildExplainHistoryMessages({
    question: "Compare powers", explanation,
    feedback: `Check this.<diagram>${JSON.stringify(spec)}</diagram>`,
    baseMessageIds: ["base-user", "base-assistant"],
    revisions: [
      { schemaVersion: 1, id: "completed", explanationMessageId: "supplement-user", text: explanation, feedback: "Check this.",
        annotations: [], createdAt: "2026-10-08T00:00:00Z", supplement: "I compared x^3." },
      { schemaVersion: 1, id: "interrupted", explanationMessageId: "interrupted-user", text: explanation, feedback: "", status: "incomplete",
        annotations: [], createdAt: "2026-10-08T00:01:00Z", supplement: "I might compare x^4." },
    ],
  });
  const stored = messages[1].diagrams?.[0].spec;
  assert.deepEqual(stored?.type === "plot" ? stored.fns?.map(fn => [fn.expr, fn.role]) : undefined,
    [["x^2", "student"], ["x^3", "student"], ["x^4", "given"], ["x^5", "given"]]);
  assert.equal(messages[1].displayText, "Check this.");
});

test("讲题历史第一条是题目加学生讲解，第二条是检查结果", () => {
  const messages = buildExplainHistoryMessages({
    question: "求导数",
    explanation: "  先用链式法则  ",
    feedback: "  讲对了大半  ",
  });

  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "user");
  assert.equal(messages[0].displayText, "题目：求导数\n\n我的讲解：先用链式法则");
  assert.equal(messages[1].role, "assistant");
  assert.equal(messages[1].displayText, "讲对了大半");
});

test("追问往返也进历史：以前只存第一轮，追问回来就接不上了", () => {
  const messages = buildExplainHistoryMessages({
    question: "求导数",
    explanation: "先用链式法则",
    feedback: "讲对了大半",
    followUps: [
      { role: "user", displayText: "第二步为什么要换元？" },
      { role: "assistant", displayText: "因为内层是复合函数。" },
    ],
  });

  assert.deepEqual(messages.map((message) => message.role), ["user", "assistant", "user", "assistant"]);
  assert.equal(messages[2].displayText, "第二步为什么要换元？");
  assert.equal(messages[3].displayText, "因为内层是复合函数。");
});

test("这次检查用的原图跟着第一条消息走，追问默认没有图", () => {
  const messages = buildExplainHistoryMessages({
    question: "图片题目",
    explanation: "我是这么想的",
    feedback: "结论对",
    images: [{ dataUrl: "data:image/jpeg;base64,AAA" }, { dataUrl: "data:image/jpeg;base64,BBB" }],
    followUps: [{ role: "user", displayText: "再问一句" }],
  });

  assert.deepEqual(messages[0].imageDataUrls, [
    "data:image/jpeg;base64,AAA",
    "data:image/jpeg;base64,BBB",
  ]);
  assert.deepEqual(messages[1].imageDataUrls, undefined);
  assert.deepEqual(messages[2].imageDataUrls, []);
});

test("覆盖保存用同一个 session.id，标题和创建时间都不变", () => {
  const first = buildExplainHistorySession({
    session,
    ownerId: "owner-a",
    subjectKey: "math",
    defaultSubject: "math",
    question: "求导数",
    explanation: "先用链式法则",
    rawFeedback: '{"verdict":"对"}',
    feedback: "讲对了大半",
    hadImage: false,
    messageRecords: [{}, {}],
    now: "2026-09-01T00:01:00.000Z",
  });
  const afterFollowUp = buildExplainHistorySession({
    session,
    ownerId: "owner-a",
    subjectKey: "math",
    defaultSubject: "math",
    question: "求导数",
    explanation: "先用链式法则",
    rawFeedback: '{"verdict":"对"}',
    feedback: "讲对了大半",
    hadImage: false,
    messageRecords: [{}, {}, {}, {}],
    now: "2026-09-01T00:05:00.000Z",
  });

  assert.equal(first.id, afterFollowUp.id);
  assert.equal(first.createdAt, afterFollowUp.createdAt);
  assert.equal(afterFollowUp.updatedAt, "2026-09-01T00:05:00.000Z");
  assert.equal(afterFollowUp.historyType, "explain");
  assert.equal(afterFollowUp.messages.length, 4);
  // explanation / feedbackRaw 是"继续对话"复原页面状态用的，不是展示用的。
  assert.equal(afterFollowUp.explanation, "先用链式法则");
  assert.equal(afterFollowUp.feedbackRaw, '{"verdict":"对"}');
  assert.equal(afterFollowUp.wrongBookEntryId, null);
});

test("有没有图片看三处：本轮、会话、已落盘的消息记录", () => {
  const base = {
    session,
    ownerId: "owner-a",
    subjectKey: "math",
    defaultSubject: "math",
    question: "求导数",
    explanation: "x",
    rawFeedback: "y",
    feedback: "y",
    now: "2026-09-01T00:00:00.000Z",
  };
  assert.equal(buildExplainHistorySession({ ...base, hadImage: false, messageRecords: [{}] }).hadImage, false);
  assert.equal(buildExplainHistorySession({ ...base, hadImage: true, messageRecords: [{}] }).hadImage, true);
  assert.equal(
    buildExplainHistorySession({ ...base, hadImage: false, messageRecords: [{ hadImage: true }] }).hadImage,
    true,
  );
  assert.equal(
    buildExplainHistorySession({
      ...base,
      session: { ...session, hadImage: true },
      hadImage: false,
      messageRecords: [{}],
    }).hadImage,
    true,
  );
});

test("contextual explain 的历史保留来源稳定 ID，但不把上下文扩进云端字段", () => {
  const built = buildExplainHistorySession({
    session,
    ownerId: "owner-a",
    subjectKey: "math",
    defaultSubject: "math",
    question: "求导数",
    explanation: "先用链式法则",
    rawFeedback: "y",
    feedback: "y",
    hadImage: false,
    messageRecords: [{}, {}],
    contextTarget: { kind: "wrong", id: "entry-1" },
    now: "2026-09-01T00:00:00.000Z",
  });
  assert.ok(built.contextTarget);
  assert.equal(explainTargetKey(built.contextTarget), "wrong:entry-1");
  assert.equal(built.contextTarget.id, "entry-1");
});

test("学科缺失时回落到调用方给的默认学科，这里不另造一个事实来源", () => {
  const built = buildExplainHistorySession({
    session,
    ownerId: "owner-a",
    subjectKey: "",
    defaultSubject: "math",
    question: "求导数",
    explanation: "x",
    rawFeedback: "y",
    feedback: "y",
    hadImage: false,
    messageRecords: [{}],
    now: "2026-09-01T00:00:00.000Z",
  });
  assert.equal(built.subject, "math");
});

test("闲聊学科用另一套反馈格式，其余学科用严格 JSON 那套", () => {
  assert.equal(explainFeedbackInstructionFor("general"), GENERAL_EXPLAIN_FEEDBACK_INSTRUCTION + "\n" + TAKEAWAY_INSTRUCTION);
  for (const subject of ["math", "physics", "chemistry", "biology"]) {
    assert.equal(explainFeedbackInstructionFor(subject), EXPLAIN_FEEDBACK_INSTRUCTION);
  }
  // prompt 属于 AI 语义，迁移时一个字都不该动。
  assert.match(EXPLAIN_FEEDBACK_INSTRUCTION, /"verdict":"整体结论和最早出错位置"/);
  assert.match(EXPLAIN_FEEDBACK_INSTRUCTION, /total 固定为 4/);
});

test("讲题检查的请求生命周期：迟到的响应不会写进新一轮", async () => {
  const hook = await read("../src/explain/useExplainSession.ts");

  // 每一轮都用自己的 controller，只有它仍然是当前那一个时才清空。
  assert.equal((hook.match(/new AbortController\(\)/g) || []).length, 2);
  assert.equal(
    (hook.match(/if \(requestControllerRef\.current === controller\) requestControllerRef\.current = null;/g) || []).length,
    2,
  );
  // E10: 首轮中断保留可见反馈并标记未完成，允许核对原任务。
  assert.match(hook, /setCheckPreview\(\{ text: previewText, incomplete: true \}\)/);
  // 新开一次检查会丢掉上一条会话身份，不会把新反馈续写进旧历史。
  assert.match(hook, /sessionRef\.current = null;\s*pendingBaseMessageIdsRef\.current = \{ user: makeMessageId\(\) \};\s*setSessionCompleted\(false\);/);
  // P5: 追问失败保留实际收到的正文，输入框恢复原文以查看原任务。
  assert.match(hook, /setFollowUpInput\(question\);/);
  assert.match(hook, /const partial = partialReply\(assistantId\)/);
  // 模型固定 default，provider / prompt / 扣量语义都不在这里改。
  assert.equal((hook.match(/const explainModel = "default";/g) || []).length, 2);
  assert.doesNotMatch(code(hook), /reasoning_effort|modelKey|deepseek|qwen/i);
});

test("讲题检查的 Context Planner：没有把错误的额度预检当成拦截手段", async () => {
  const hook = code(await read("../src/explain/useExplainSession.ts"));

  // P1 review：remainingCredits 是 token credit，"这个计划要发起 N 次调用"
  // 是调用次数，两者单位不同，硬比会误挡本来该走的用户；已删除，不应该
  // 再出现在这份 runtime 里，也不应该再是 ExplainSessionDeps 的一个字段。
  assert.doesNotMatch(hook, /remainingCredits/);
  assert.doesNotMatch(hook, /plannedCallCount/);

  // provider_context_overflow 的自动降级重规划/局部重拆——真实的行为
  // （direct→chunked、只重拆撞限的那一段、有限次数不无限递归）由
  // test/explain-context-overflow-recovery.test.ts 用真实 fetch 桩全流程
  // 驱动验证，这里不重复对内部变量名做正则断言，避免测试和实现细节过度
  // 耦合。
  assert.match(hook, /CONTEXT_OVERFLOW_MAX_REPLANS/);
  assert.match(hook, /CONTEXT_OVERFLOW_MAX_LOCAL_SPLITS/);
  assert.match(hook, /budgetScale/);
});

test("讲题检查在业务创建时分配基础消息 id，App 只负责把它写进历史", async () => {
  const hook = await read("../src/explain/useExplainSession.ts");
  const app = await readAppFile();
  assert.match(app, /useHistoryPersistence\(/);
  assert.match(hook, /pendingBaseMessageIdsRef/);
  assert.match(hook, /pendingBaseMessageIdsRef\.current = \{ user: makeMessageId\(\) \}/);
  assert.match(hook, /assistantId:\s*makeMessageId\(\)/);
  assert.match(hook, /baseMessageIds,\s*\n\s*\};/s);
  assert.doesNotMatch(
    await readSource("src/history/useHistoryPersistence.ts"),
    /session\.baseMessageIds\s*=/,
    "App 的持久化编排层不应拥有或回写基础消息 id",
  );
});

test("聊天页的图片选择器只管张数和压缩，不做权益判断", async () => {
  const picker = await read("../src/chat/useChatImagePicker.ts");
  // Compression moved into the shared draft preparation (image pre-upload, #107); the picker only counts.
  const preparation = await read("../src/images/useImageDraftPreparation.ts");
  assert.match(picker, /useImageDraftPreparation/);
  assert.match(preparation, /readImageAsCompressedBase64/);
  assert.match(picker, /maxImagesThisTurn - getImages\(\)\.length/);
  for (const source of [picker, preparation]) {
    assert.doesNotMatch(code(source), /entitlement|planKey|hasFeature|MAX_IMAGE_DIMENSION|JPEG_QUALITY/);
  }
});
