import test from "node:test";
import assert from "node:assert/strict";
import {
  clipExplainText,
  createExplainLaunchState,
  explainTargetKey,
  parseExplainTarget,
  queryForExplainTarget,
  resolveExplainContext,
  type ExplainContextTarget,
} from "../src/explain/explainContext.ts";
import { planExplainCheck } from "../src/explain/contextPlanner.ts";

const target: ExplainContextTarget = { kind: "wrong", id: "entry-7" };

test("讲题上下文的深链只保存 kind/id，不把题目正文放进 query", () => {
  const state = createExplainLaunchState(target, {
    origin: "wrong-book",
    problemText: "含有隐私的题目正文",
    studentExplanation: "学生的完整长讲解",
  });
  const query = queryForExplainTarget(target);
  assert.equal(parseExplainTarget(query)?.kind, "wrong");
  assert.equal(parseExplainTarget(query)?.id, "entry-7");
  assert.doesNotMatch(query, /隐私|完整长讲解/);
  assert.equal(explainTargetKey(state.target), "wrong:entry-7");
});

test("本地有错题和完整关联历史时，保留题目、卡点、历史引用和可访问图片", async () => {
  const image = {
    dataUrl: "data:image/jpeg;base64,AAA",
    base64: "AAA",
    mediaType: "image/jpeg",
    blob: new Blob(["image"], { type: "image/jpeg" }),
  };
  const resolved = await resolveExplainContext({
    target,
    launchState: createExplainLaunchState(target, { origin: "review" }),
    wrongEntries: [{
      id: "entry-7",
      subject: "physics",
      problem: "小球从斜面滑下，求速度",
      historySessionId: "solve-7",
      imageIds: ["image-7"],
      stuckPoint: { text: "不会列受力方程", source: "student", confirmed: true },
    }],
    historySessions: [{
      id: "solve-7",
      historyType: "solve",
      problem: "小球从斜面滑下，求速度",
      messages: [
        { role: "assistant", displayText: "先说说你会用哪些定律" },
        { role: "user", displayText: "我不会列受力方程" },
      ],
    }],
    loadImage: async () => ({ blob: image.blob }),
    readImage: async () => image,
  });
  assert.equal(resolved.source, "local-complete");
  assert.equal(resolved.subjectKey, "physics");
  assert.equal(resolved.historySessionId, "solve-7");
  assert.equal(resolved.stuckPoint, "不会列受力方程");
  assert.match(resolved.historyReference, /不会列受力方程/);
  assert.equal(resolved.images.length, 1);
  assert.equal(resolved.notice, "");
});

test("只有云端摘要或图片不可访问时，明确降级且不伪造完整上下文", async () => {
  const resolved = await resolveExplainContext({
    target: { kind: "session", id: "cloud-1" },
    historySessions: [{
      id: "cloud-1",
      historyType: "solve",
      problem: "云端题目",
      summaryOnly: true,
      hadImage: true,
      messages: [{ role: "assistant", displayText: "只保留了结论概要" }],
    }],
    loadImage: async () => null,
    readImage: async () => { throw new Error("unreachable"); },
  });
  assert.equal(resolved.source, "cloud-summary");
  assert.match(resolved.notice, /只能看到概要/);
  assert.equal(resolved.images.length, 0);

  const imageMissing = await resolveExplainContext({
    target: { kind: "wrong", id: "missing-image" },
    wrongEntries: [{ id: "missing-image", problem: "题目", imageIds: ["not-local"] }],
    loadImage: async () => null,
    readImage: async () => { throw new Error("unreachable"); },
  });
  assert.equal(imageMissing.source, "local-record");
  assert.match(imageMissing.notice, /图片当前无法读取/);
  assert.equal(imageMissing.images.length, 0);
});

test("原记录不存在时仍可用路由 state 的快照，并如实保留缺失提示", async () => {
  const resolved = await resolveExplainContext({
    target: { kind: "session", id: "gone-session" },
    launchState: createExplainLaunchState(
      { kind: "session", id: "gone-session" },
      {
        origin: "session-end",
        subjectKey: "chemistry",
        problemText: "快照里的题目",
        studentExplanation: "快照里的讲解",
        historyReference: "快照里的相关记录",
      },
    ),
  });
  assert.equal(resolved.source, "local-complete");
  assert.equal(resolved.problemText, "快照里的题目");
  assert.equal(resolved.studentExplanation, "快照里的讲解");
  assert.equal(resolved.subjectKey, "chemistry");
  assert.equal(resolved.notice, "");

  const missing = await resolveExplainContext({ target: { kind: "wrong", id: "gone-entry" } });
  assert.equal(missing.source, "missing");
  assert.match(missing.notice, /没有找到原记录/);
});

test("当前账号的同 ID 记录胜过旧快照，删除后也不会复活旧题目", async () => {
  const sameTarget = { kind: "wrong" as const, id: "entry-versioned" };
  const oldState = createExplainLaunchState(sameTarget, {
    ownerId: "owner-a",
    origin: "wrong-book",
    problemText: "旧版本题目",
    studentExplanation: "旧版本讲解",
    stuckPoint: "旧版本卡点",
  });
  const current = await resolveExplainContext({
    target: sameTarget,
    currentOwnerId: "owner-b",
    launchState: oldState,
    wrongEntries: [{
      id: sameTarget.id,
      ownerId: "owner-b",
      problem: "新版本题目",
      explanation: "新版本讲解",
      stuckPoint: { text: "新版本卡点", source: "student", confirmed: true },
    }],
  });
  assert.equal(current.problemText, "新版本题目");
  assert.equal(current.studentExplanation, "新版本讲解");
  assert.equal(current.stuckPoint, "新版本卡点");
  assert.equal(current.source, "local-record");

  const deleted = await resolveExplainContext({
    target: sameTarget,
    currentOwnerId: "owner-b",
    launchState: oldState,
    wrongEntries: [],
  });
  assert.equal(deleted.problemText, "");
  assert.equal(deleted.studentExplanation, "");
  assert.equal(deleted.source, "missing");
  assert.match(deleted.notice, /没有找到原记录/);
});

test("混合记录显式标记为其他账号时不会进入上下文", async () => {
  const resolved = await resolveExplainContext({
    target: { kind: "session", id: "foreign-session" },
    currentOwnerId: "owner-b",
    historySessions: [{
      id: "foreign-session",
      ownerId: "owner-a",
      problem: "不属于当前账号的题目",
      messages: [{ role: "user", displayText: "不应读到" }],
    }],
    launchState: createExplainLaunchState(
      { kind: "session", id: "foreign-session" },
      { ownerId: "owner-a", problemText: "不应读到" },
    ),
  });
  assert.equal(resolved.source, "missing");
  assert.equal(resolved.problemText, "");
  assert.doesNotMatch(resolved.historyReference, /不应读到/);
});

test("当前账号存在时，缺少 owner 的旧 route state 不会复活上一账号正文", async () => {
  const sameTarget = { kind: "wrong" as const, id: "ownerless-stale" };
  const resolved = await resolveExplainContext({
    target: sameTarget,
    currentOwnerId: "owner-b",
    launchState: createExplainLaunchState(sameTarget, {
      problemText: "上一账号遗留题目",
      studentExplanation: "上一账号遗留讲解",
    }),
    wrongEntries: [],
    historySessions: [],
    flashcards: [],
  });
  assert.equal(resolved.source, "missing");
  assert.equal(resolved.problemText, "");
  assert.equal(resolved.studentExplanation, "");
  assert.match(resolved.notice, /没有找到原记录/);
});

test("clipExplainText 本身仍是一个可用的省略-裁剪工具（仅供 UI 预览等场景使用）", () => {
  const clipped = clipExplainText("甲".repeat(80), 40);
  assert.ok(clipped.omittedCharacters > 0);
  assert.match(clipped.text, /中间内容已省略/);
});

// P1：Context Planner 不再对"学生原文"做固定字符数的静默截断。旧版本在这里
// 用 EXPLAIN_STUDENT_CHAR_BUDGET=12000 / EXPLAIN_CONTEXT_CHAR_BUDGET=6000
// 对讲解原文和历史参考做静默截断；下面验证新行为：只要单次请求放得下（当前
// 保守容量是 128K token，13,000 个汉字远远够不上这个量级），就完整发送。
test("13,000 字的讲解和 7,000 字的历史参考仍能放进单次请求，不再被截断", () => {
  const plan = planExplainCheck({
    problem: "题目",
    explanation: "乙".repeat(13_000),
    historyReference: "丙".repeat(7_000),
    stuckPoint: "卡点",
    imageCount: 0,
    feedbackInstruction: "反馈协议",
    titleInstruction: "标题协议",
    contextSource: "cloud-summary",
  });
  assert.equal(plan.mode, "direct");
  if (plan.mode !== "direct") return;
  assert.equal(plan.omittedReferenceCharacters, 0);
  assert.match(plan.prompt, new RegExp(`乙{13000}`));
  assert.match(plan.prompt, new RegExp(`丙{7000}`));
  assert.doesNotMatch(plan.prompt, /中间内容已省略/);
  assert.match(plan.prompt, /关联学习记录（仅作参考/);
});

test("12,001 字的讲解也不会被截断（回归旧的 12,000 字上限）", () => {
  const explanation = "丁".repeat(12_001);
  const plan = planExplainCheck({
    problem: "题目",
    explanation,
    historyReference: "",
    stuckPoint: "",
    imageCount: 0,
    feedbackInstruction: "反馈协议",
    titleInstruction: "标题协议",
  });
  assert.equal(plan.mode, "direct");
  if (plan.mode !== "direct") return;
  assert.ok(plan.prompt.includes(explanation), "完整讲解原文必须逐字出现在 prompt 里");
});
