import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { acceptAiStuckPointCandidate, aiStuckPointFromConversation, clearStuckPoint, confirmAiStuckPoint, editStuckPoint, hasReliableAiStuckEvidence, invalidateStuckPointForContentEdit, normalizeStuckPoint, studentStuckPoint, stuckPointForPersistence, visibleStuckPoint } from "../src/study/stuckPoint.ts";
import { makeMessageId } from "../src/messageId.ts";
import { parseSolveReply } from "../shared/solveReply.ts";

test("W05 卡点区分 AI 建议、学生确认和清除", () => {
  const ai = normalizeStuckPoint({ text: "代入后不知道下一步", source: "ai", confirmed: false, evidenceMessageId: "msg-1700000000000-answer", contentRevision: "rev-answer" });
  assert.equal(ai?.source, "ai");
  assert.equal(visibleStuckPoint(ai)?.text, "代入后不知道下一步");
  assert.equal(hasReliableAiStuckEvidence(ai), true);
  const student = studentStuckPoint("我卡在单位换算");
  assert.deepEqual(student, { text: "我卡在单位换算", source: "student", confirmed: true });
  assert.equal(visibleStuckPoint({ text: "旧卡点", source: "ai", cleared: true }), null);
  assert.equal(visibleStuckPoint({ text: "缺引用的旧建议", source: "ai" }), null);
  assert.equal(hasReliableAiStuckEvidence({ text: "缺引用的旧建议", source: "ai" }), false);
});

test("W05 非法或过长卡点不进入认知状态", () => {
  assert.equal(normalizeStuckPoint({ text: "", source: "ai" }), null);
  assert.equal(normalizeStuckPoint({ text: "卡点", source: "unknown" }), null);
  assert.equal(normalizeStuckPoint({ text: "x".repeat(241), source: "student" }), null);
});

test("W05 学生确认、编辑或清除后，旧 AI 候选不能异步复活", () => {
  const candidate = { text: "卡在代入", source: "ai", confirmed: false, contentRevision: "r1", evidenceMessageId: "msg-1-token" } as const;
  assert.equal(confirmAiStuckPoint(candidate, "r1")?.confirmed, true);
  assert.equal(editStuckPoint(candidate, "我卡在单位换算")?.source, "student");
  const cleared = clearStuckPoint();
  assert.equal(acceptAiStuckPointCandidate(candidate, { contentRevision: "r1", evidenceMessageId: "msg-1-token", current: cleared }), null);
  assert.equal(acceptAiStuckPointCandidate(candidate, { contentRevision: "r2", evidenceMessageId: "msg-1-token", current: null }), null);
  assert.equal(acceptAiStuckPointCandidate(candidate, { contentRevision: "r1", evidenceMessageId: "msg-1-token", current: null })?.text, "卡在代入");
});

test("W05 只从真实学生回答的 stuck 评价生成候选，不把开场题目当成卡点证据", () => {
  const opener = { id: "msg-1-opener", role: "user", displayText: "题目：求函数", revision: "rev-opener" };
  const answer = { id: "msg-2-answer", role: "user", displayText: "我代入以后不知道下一步", revision: "rev-answer" };
  const assistant = {
    id: "msg-3-ai",
    role: "assistant",
    displayText: "先看看这里。",
    evaluation: {
      schemaVersion: 1,
      source: "ai",
      targetMessageId: answer.id,
      verdict: "stuck",
      stuckPoint: "代入后不知道下一步",
    },
  };
  const candidate = aiStuckPointFromConversation([opener, { id: "msg-1-ai", role: "assistant", displayText: "先想想。" }, answer, assistant]);
  assert.deepEqual(candidate, {
    text: "代入后不知道下一步",
    source: "ai",
    confirmed: false,
    evidenceMessageId: answer.id,
    contentRevision: answer.revision,
  });
  assert.equal(aiStuckPointFromConversation([
    opener,
    {
      id: "msg-1-ai",
      role: "assistant",
      evaluation: { schemaVersion: 1, source: "ai", targetMessageId: opener.id, verdict: "stuck", stuckPoint: "不能把题目提交当回答" },
    },
  ]), null);
});

test("W05 最新评价优先，got_it、错目标和缺卡点都不复用旧候选", () => {
  const answer = { id: "msg-2-answer", role: "user", displayText: "我会代入", revision: "rev-answer" };
  const older = {
    id: "msg-3-old-ai",
    role: "assistant",
    evaluation: { schemaVersion: 1, source: "ai", targetMessageId: answer.id, verdict: "stuck", stuckPoint: "旧卡点" },
  };
  const gotIt = {
    id: "msg-4-new-ai",
    role: "assistant",
    evaluation: { schemaVersion: 1, source: "ai", targetMessageId: answer.id, verdict: "got_it" },
  };
  assert.equal(aiStuckPointFromConversation([answer, older, gotIt]), null);
  assert.equal(aiStuckPointFromConversation([answer, {
    role: "assistant",
    evaluation: { schemaVersion: 1, source: "ai", targetMessageId: "legacy:session:1", verdict: "stuck", stuckPoint: "不能越权" },
  }]), null);
});

test("W05 内容被改写后清掉旧 AI 建议，但保留学生自己的记录", () => {
  const ai = { text: "代入后卡住", source: "ai", confirmed: true, contentRevision: "r1", evidenceMessageId: "msg-1-token" };
  assert.equal(invalidateStuckPointForContentEdit(ai, true)?.cleared, true);
  const student = studentStuckPoint("我卡在单位换算");
  assert.equal(invalidateStuckPointForContentEdit(student, true)?.text, "我卡在单位换算");
  assert.equal(invalidateStuckPointForContentEdit(ai, false)?.text, "代入后卡住");
});

test("W05 过长的 AI 卡点降级为空，不把模型输出直接写进错题", () => {
  const answer = { id: "msg-1700000000000-answer", role: "user", displayText: "我卡住了", revision: "rev-answer" };
  assert.equal(aiStuckPointFromConversation([
    answer,
    {
      role: "assistant",
      evaluation: {
        schemaVersion: 1,
        source: "ai",
        targetMessageId: answer.id,
        verdict: "stuck",
        stuckPoint: "x".repeat(121),
      },
    },
  ]), null);
});

test("W05 最新节点评价格式损坏时不回收更早的卡点", () => {
  const answer = { id: "msg-1700000000000-answer", role: "user", displayText: "我卡住了", revision: "rev-answer" };
  assert.equal(aiStuckPointFromConversation([
    answer,
    {
      role: "assistant",
      evaluation: {
        schemaVersion: 1,
        source: "ai",
        targetMessageId: answer.id,
        verdict: "stuck",
        stuckPoint: "较早的卡点",
      },
    },
    {
      role: "assistant",
      evaluation: { schemaVersion: 2, source: "ai", targetMessageId: answer.id, verdict: "got_it" },
    },
  ]), null);
});

test("W05 迟到候选不能覆盖更新版本或错账号/请求", () => {
  const candidate = { text: "卡在代入", source: "ai", confirmed: false, contentRevision: "r1", evidenceMessageId: "msg-1-token" };
  assert.equal(acceptAiStuckPointCandidate(candidate, {
    contentRevision: "r1",
    evidenceMessageId: "msg-1-token",
    current: { text: "新卡点", source: "ai", contentRevision: "r2", evidenceMessageId: "msg-2-token" },
  }), null);
  assert.equal(acceptAiStuckPointCandidate(candidate, {
    contentRevision: "r1",
    evidenceMessageId: "msg-1-token",
    current: null,
    entryId: "entry-1",
    candidateEntryId: "entry-2",
  }), null);
  assert.equal(acceptAiStuckPointCandidate(candidate, {
    contentRevision: "r1",
    evidenceMessageId: "msg-1-token",
    current: null,
    ownerId: "user-1",
    candidateOwnerId: "user-2",
  }), null);
  assert.equal(acceptAiStuckPointCandidate(candidate, {
    contentRevision: "r1",
    evidenceMessageId: "msg-1-token",
    current: null,
    requestId: "request-1",
    candidateRequestId: "request-2",
  }), null);
});

test("W05 候选清洗失败不阻塞原题保存，学生手记仍可独立保存", () => {
  assert.equal(stuckPointForPersistence({
    text: "模型随便给的卡点",
    source: "ai",
    evidenceMessageId: "legacy:session:1",
    contentRevision: "r1",
  }), null);
  assert.deepEqual(stuckPointForPersistence({
    text: "我卡在单位换算",
    source: "student",
  }), {
    text: "我卡在单位换算",
    source: "student",
    confirmed: false,
  });
});

test("D1-5 action feedback is attributed to the original answer before a correction's legacy got_it evaluation", () => {
  const original = { role: "user", id: "msg-20-original", displayText: "alpha beta" };
  const block = (raw: unknown, body = "") => `\`\`\`study-marks\n${JSON.stringify(raw)}\n\`\`\`\n${body}`;
  const marked = { role: "assistant", id: "msg-21-marked", displayText: block({ marks: [
    { id: 1, kind: "cross", verdict: "wrong", quote: "alpha" },
    { id: 2, kind: "cross", verdict: "wrong", quote: "beta" },
  ] }, "[[mark:1]] alpha note\n\n[[mark:2]] beta note") };
  for (const [kind, result] of [["fix", "fixed"], ["dispute", "retracted"], ["fix", "stands"]]) {
    const action = { role: "user", id: "msg-22-action", revision: "msg-22-action", displayText: `[[${kind}:1]] changed alpha` };
    const feedback = { role: "assistant", id: "msg-23-feedback", displayText: block({ resolve: [{ of: 1, result }] }, "Reviewed"),
      evaluation: { schemaVersion: 1, source: "ai", targetMessageId: action.id, targetRevision: action.revision, verdict: "got_it" } };
    const point = aiStuckPointFromConversation([original, marked, action, feedback], true);
    assert.equal(point?.text, result === "stands" ? "alpha note" : "beta note");
    assert.equal(point?.evidenceMessageId, original.id);
    assert.deepEqual(stuckPointForPersistence(point), point);
    assert.equal(aiStuckPointFromConversation([original, marked, action, feedback], false), null);
    // A later evaluation may still target the correction rather than its original answer.
    const evaluationOnly = { ...feedback, id: "msg-25-evaluation", displayText: "Understood" };
    const laterPoint = aiStuckPointFromConversation([original, marked, action, feedback, evaluationOnly], true);
    assert.equal(laterPoint?.text, result === "stands" ? "alpha note" : "beta note");
    assert.equal(laterPoint?.evidenceMessageId, original.id);
    assert.deepEqual(stuckPointForPersistence(laterPoint), laterPoint);
    // No dependency on the optional resolve fence for attributing the action's feedback.
    assert.equal(aiStuckPointFromConversation([original, marked, action, { ...feedback, displayText: "Reviewed" }], true)?.text, "alpha note");
    const ordinary = { role: "user", id: "msg-24-intervening", displayText: "new answer" };
    assert.equal(aiStuckPointFromConversation([original, marked, ordinary, action, feedback], true), null);
  }
});

const solveFixtureUser = (displayText: string) => {
  const id = makeMessageId();
  return { id, revision: id, role: "user", apiContent: displayText, displayText };
};

const solveFixtureAssistant = (displayText: string, evaluation?: unknown) => {
  const id = makeMessageId();
  return { id, role: "assistant", apiContent: displayText, displayText, ...(evaluation ? { evaluation } : {}) };
};

const solveMarks = (raw: unknown, body: string) => `\`\`\`study-marks\n${JSON.stringify(raw)}\n\`\`\`\n${body}`;

function solveEvaluationReply(targetMessageId: string, targetRevision: string | undefined, includeResolution: boolean, includeEvaluation = true) {
  const candidate = {
    schemaVersion: 1,
    source: "ai",
    targetMessageId,
    verdict: "got_it",
    ...(targetRevision === undefined ? {} : { targetRevision }),
  };
  const raw = `${includeResolution ? `${solveMarks({ resolve: [{ of: 1, result: "fixed" }] }, "Reviewed.")}\n` : ""}<node-evaluation>${JSON.stringify(candidate)}</node-evaluation>`;
  const parsed = parseSolveReply(raw, targetMessageId);
  assert.ok(parsed.evaluation, "the fixture must use the same bound evaluation shape as solve replies");
  return solveFixtureAssistant(parsed.text, includeEvaluation ? parsed.evaluation : undefined);
}

function realSolveCorrectionFixture(targetRevision: "matching" | "stale" | undefined, directActionReply: boolean) {
  const answer = solveFixtureUser("alpha beta");
  const markedReply = solveFixtureAssistant(solveMarks({ marks: [
    { id: 1, kind: "cross", verdict: "wrong", quote: "alpha" },
    { id: 2, kind: "cross", verdict: "wrong", quote: "beta" },
  ] }, "[[mark:1]] alpha note\n\n[[mark:2]] beta note"));
  const action = solveFixtureUser("[[fix:1]] corrected alpha");
  const actionReplyRevision = directActionReply && targetRevision === "matching"
    ? action.id
    : directActionReply ? targetRevision : undefined;
  const actionReply = solveEvaluationReply(action.id, actionReplyRevision, true, directActionReply);
  if (!directActionReply) {
    const laterEvaluation = solveEvaluationReply(action.id, targetRevision === "matching" ? action.id : targetRevision, false);
    return { messages: [answer, markedReply, action, actionReply, laterEvaluation], answer, action };
  }
  return { messages: [answer, markedReply, action, actionReply], answer, action };
}

test("D1-5 real solve messages trace correction got_it back to the unresolved mark for all target revision forms", () => {
  const cases = [
    { name: "direct action reply with matching revision", targetRevision: "matching", directActionReply: true },
    { name: "later evaluation without target revision", targetRevision: undefined, directActionReply: false },
    { name: "later evaluation with a stale target revision", targetRevision: "stale", directActionReply: false },
    { name: "direct action reply without target revision", targetRevision: undefined, directActionReply: true },
    { name: "direct action reply with a stale target revision", targetRevision: "stale", directActionReply: true },
    { name: "later evaluation with matching revision", targetRevision: "matching", directActionReply: false },
  ] as const;
  for (const { name, targetRevision, directActionReply } of cases) {
    const fixture = realSolveCorrectionFixture(targetRevision, directActionReply);
    assert.match(fixture.answer.id, /^msg-\d+-\S+$/, `${name}: answer uses makeMessageId format`);
    assert.equal(fixture.answer.revision, fixture.answer.id, `${name}: answer revision is immutable id`);
    assert.equal(fixture.action.revision, fixture.action.id, `${name}: correction revision is immutable id`);
    const point = aiStuckPointFromConversation(fixture.messages, true);
    assert.equal(point?.text, "beta note", name);
    assert.equal(point?.evidenceMessageId, fixture.answer.id, name);
    assert.equal(point?.contentRevision, fixture.answer.id, name);
    assert.deepEqual(stuckPointForPersistence(point), point, `${name}: persistence accepts the recovered original evidence`);
    assert.equal(aiStuckPointFromConversation(fixture.messages, false), null, `${name}: disabled annotation learning keeps legacy behavior`);
  }
});

test("D1-5 correction recovery still rejects duplicate original ids and changed original revisions", () => {
  const fixture = realSolveCorrectionFixture("stale", false);
  const [answer, markedReply, action, actionReply, laterEvaluation] = fixture.messages;
  assert.equal(aiStuckPointFromConversation([
    answer,
    { ...answer, displayText: answer.displayText },
    markedReply,
    action,
    actionReply,
    laterEvaluation,
  ], true), null, "duplicate original ids are not unique evidence");
  assert.equal(aiStuckPointFromConversation([
    { ...answer, revision: `${answer.id}-edited` },
    markedReply,
    action,
    actionReply,
    laterEvaluation,
  ], true), null, "a changed original revision invalidates the old mark protocol");
});

test("SolvePage saves the exact stuck-point candidate used by the wrong-book path", () => {
  const source = readFileSync(new URL("../src/solve/SolvePage.tsx", import.meta.url), "utf8");
  assert.ok(source.includes("const stuckPoint = aiStuckPointFromConversation(conversation);"));
  assert.ok(source.includes("...(stuckPoint ? { stuckPoint } : {})"));
});
