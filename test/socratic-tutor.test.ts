import test from "node:test";
import assert from "node:assert/strict";
import { buildStudyTurnBody, parseStudyTurnRequest, STUDY_TURN_BODY_FIELDS } from "../shared/studyTurn.ts";
import { SOCRATIC_TUTOR_PROMPT, withSocraticTutorPrompt } from "../shared/socraticTutor.ts";
import { bindSocraticTutorOwner, currentSocraticTutorChoice, setSocraticTutorChoice, socraticTutorForTurn } from "../src/ai/socraticTutorPreference.ts";
import { canonicalSession } from "../shared/conversationCloud.ts";
import { readFileSync } from "node:fs";
import { askClaude } from "../src/ai/studyApi.ts";
import { createAskClaudeHandler } from "../cloudflare/api/ai/study-answer.js";
import { buildHistoryMessageRecords } from "../src/history/historyPersistence.ts";
import { restoreHistoryMessages } from "../src/history/historyRestoration.ts";
import { unansweredResume } from "../src/solve/unansweredResume.ts";

const entry = { subjects: ["math"], modes: ["solve", "explain", "chat"], phases: ["default", "question_extraction"] };

test("protocol keeps only literal true, accepts malformed values as absent, and preserves body key order", () => {
  assert.ok(STUDY_TURN_BODY_FIELDS.indexOf("socraticTutor") < STUDY_TURN_BODY_FIELDS.indexOf("timeZone"));
  for (const value of [undefined, false, "true", 1, null]) {
    const parsed = parseStudyTurnRequest({ subject: "math", mode: "solve", socraticTutor: value }, entry);
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.equal(parsed.turn.socraticTutor, undefined);
  }
  const enabled = parseStudyTurnRequest({ subject: "math", mode: "solve", socraticTutor: true }, entry);
  assert.equal(enabled.ok && enabled.turn.socraticTutor, true);
  const base = { subject: "math", mode: "solve", messages: [], modelKey: "default" };
  assert.deepEqual(buildStudyTurnBody(base), buildStudyTurnBody({ ...base, socraticTutor: false }));
  assert.equal(buildStudyTurnBody({ ...base, socraticTutor: true }).socraticTutor, true);
  assert.equal(Object.hasOwn(buildStudyTurnBody({ ...base, socraticTutor: "true" as any }), "socraticTutor"), false);
  const withClock = buildStudyTurnBody({ ...base, socraticTutor: true, timeZone: "Asia/Taipei" });
  assert.equal(Object.keys(withClock).at(-1), "timeZone");
  const invalidCombo = parseStudyTurnRequest({
    subject: "math", mode: "solve", teammate: { version: 1, id: "teacher" }, socraticTutor: true,
  }, entry);
  assert.equal(invalidCombo.ok, false, "the existing teammate/mode validation rejects unsupported solve teammate requests");
  assert.equal(!invalidCombo.ok && invalidCombo.status, 400);
  assert.equal(!invalidCombo.ok && invalidCombo.reason, "invalid_teammate");
});

test("prompt suffix is fixed, disabled bytes are unchanged, and includes the tutoring loop constraints", () => {
  const original = "BASE PROMPT\nclock";
  assert.equal(withSocraticTutorPrompt(original, false), original);
  assert.equal(withSocraticTutorPrompt(original, true), `${original}\n\n${SOCRATIC_TUTOR_PROMPT}`);
  for (const phrase of ["不要再次询问", "4–10 个具体小技能", "3–5 道", "0 没听过", "至少两次相互独立", "一次不是刚刚教过", "复习失败就降级", "边界情况", "█ 和 ░", "2–3 次", "最终答案", "间隔复习", "整合题", "薄弱点总结", "保存进度"]) {
    assert.ok(SOCRATIC_TUTOR_PROMPT.includes(phrase), phrase);
  }
  const source = readFileSync(new URL("../shared/socraticTutor.ts", import.meta.url), "utf8");
  assert.match(source.split("\n").slice(0, 4).join("\n"), /Jane Street.*\n\/\/ Source: https:\/\/github\.com\/janestreet\/agent_skills\n\/\/ Copyright \(c\) 2026 Jane Street Group, LLC\.\n\/\/ SPDX-License-Identifier: MIT/);
});

test("account preferences are isolated and sent message choices freeze retries", () => {
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } });
  try {
    bindSocraticTutorOwner(null);
    bindSocraticTutorOwner("tutor-a");
    assert.equal(currentSocraticTutorChoice(), false);
    setSocraticTutorChoice(true);
    const sent = [{ role: "user", socraticTutor: true }, { role: "assistant" }];
    setSocraticTutorChoice(false);
    assert.equal(socraticTutorForTurn(sent), true);
    assert.equal(socraticTutorForTurn([{ role: "user", socraticTutor: true }, { role: "user", socraticTutor: true }]), true,
      "a redo's later image user message retains the original turn choice");
    assert.equal(socraticTutorForTurn([{ role: "user", socraticTutor: false }]), false);
    assert.equal(socraticTutorForTurn([{ role: "user" }]), false);
    setSocraticTutorChoice(true);
    assert.equal(socraticTutorForTurn([{ role: "user", socraticTutor: false }]), false,
      "an explicit message choice wins over the current preference");
    assert.equal(socraticTutorForTurn([{ role: "user", socraticTutor: false }], true), true,
      "a boolean queue override wins over the message choice");
    assert.equal(socraticTutorForTurn([{ role: "user", socraticTutor: true }], undefined), true,
      "an absent queue override falls back to the message choice");
    setSocraticTutorChoice(false);
    const resumed = unansweredResume([{ role: "user", socraticTutor: true }], "math", [{ id: "image" }], "Q", true)!;
    assert.equal(socraticTutorForTurn(resumed.base, undefined), true,
      "an older retry without queue choice resumes from the saved message despite the current off preference");
    assert.equal(socraticTutorForTurn(resumed.base, "malformed"), true,
      "a nonboolean queue value also falls back to the saved message");
    const resumedMissing = unansweredResume([{ role: "user" }], "math", [{ id: "image" }], "Q", true)!;
    assert.equal(Object.hasOwn(resumedMissing.requestOptions.questionQueueSource, "socraticTutor"), false);
    setSocraticTutorChoice(false);
    bindSocraticTutorOwner("tutor-b");
    assert.equal(currentSocraticTutorChoice(), false);
    setSocraticTutorChoice(true);
    bindSocraticTutorOwner("tutor-a");
    assert.equal(currentSocraticTutorChoice(), false, "account A's explicit off choice is persisted");
    bindSocraticTutorOwner("tutor-b");
    assert.equal(currentSocraticTutorChoice(), true, "account B's explicit on choice is persisted");
    bindSocraticTutorOwner(null);
    assert.equal(currentSocraticTutorChoice(), false);
  } finally {
    if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
    bindSocraticTutorOwner(null);
  }
});

test("local history preserves explicit on/off choices and old missing values remain missing", async () => {
  const records = buildHistoryMessageRecords([
    { role: "user", displayText: "On", socraticTutor: true }, { role: "assistant", displayText: "Reply" },
    { role: "user", displayText: "Off", socraticTutor: false },
  ]);
  const restored = await restoreHistoryMessages({ messages: records }, {
    getImage: async () => null, readImage: async () => { throw new Error("no image required"); },
  });
  assert.equal(restored[0].socraticTutor, true);
  assert.equal(restored[2].socraticTutor, false);
  assert.equal(Object.hasOwn(canonicalSession({ id: "local-only", messages: records }).messages[0], "socraticTutor"), false);
  const legacy = await restoreHistoryMessages({ messages: [{ role: "user", displayText: "Old" }] }, {
    getImage: async () => null, readImage: async () => { throw new Error("no image required"); },
  });
  assert.equal(Object.hasOwn(legacy[0], "socraticTutor"), false);
});

test("client sends the choice only for ordinary solo solve answers", async () => {
  const cases: Array<{ mode: string; subject: string; enabled: boolean; phase?: string; teammate?: { version: number; id: string } }> = [
    { mode: "solve", subject: "math", enabled: true },
    { mode: "solve", subject: "math", teammate: { version: 1, id: "teacher" }, enabled: false },
    { mode: "solve", subject: "math", phase: "default", enabled: true },
    { mode: "solve", subject: "math", phase: "question_extraction", enabled: false },
    { mode: "explain", subject: "math", enabled: false },
    { mode: "chat", subject: "general", enabled: false },
    { mode: "chat", subject: "general", teammate: { version: 1, id: "teacher" }, enabled: false },
  ] as const;
  for (const item of cases) {
    let body: Record<string, unknown> = {};
    await askClaude([{ role: "user", content: "Question" }], item.subject, item.mode as any, "offline", "default", {
      socraticTutor: true, phase: item.phase as any, teammate: item.teammate as any,
      fetchImpl: async (_path, init) => { body = JSON.parse(String(init?.body)); return Response.json({ text: "Answer" }); },
    });
    assert.equal(body.socraticTutor === true, item.enabled, JSON.stringify(item));
  }
});

test("provider prompt appends only on solve/default/solo; every other turn and off stay unchanged", async () => {
  const capture = async (body: Record<string, unknown>) => {
    let providerBody: Record<string, any> = {};
    const handler = createAskClaudeHandler({
      getClient: () => ({}),
      requireUser: async () => ({ id: "tutor-test-user", user_metadata: {} }),
      unlimitedMode: true,
      now: () => Date.parse("2026-10-23T13:10:00Z"),
      env: { DEEPSEEK_API_KEY: "offline-test-key" },
      getProductMode: async () => "subscriptions",
      loadPromptMemories: async () => null,
      loadSearchTools: async () => null,
      loadHistoryTools: async () => null,
      loadNotionTools: async () => null,
      loadStudentPlan: async () => null,
      loadNotebookStudyContext: async () => null,
      tokenPricingForModel: () => ({ provider: "deepseek", model: "deepseek-flash", rates: { inputPerToken: 1, cachedInputPerToken: 1, outputPerToken: 1, reasoningPerToken: 1, imagePerToken: 1 }, imageTokenReservePerImage: 1, maxCompletionTokens: 4096 }),
      fetchImpl: async (_url: RequestInfo | URL, init?: RequestInit) => {
        providerBody = JSON.parse(String(init?.body));
        return Response.json({ choices: [{ message: { content: "Answer" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 2 } });
      },
    } as any);
    const result = await handler({ httpMethod: "POST", headers: {}, body: JSON.stringify({ subject: "math", mode: "solve", memoryTools: false, messages: [{ role: "user", content: "Question" }], ...body }) });
    assert.equal(result.statusCode, 200, String(result.body));
    assert.ok(Array.isArray(providerBody.messages), JSON.stringify(providerBody));
    return String(providerBody.messages?.[0]?.content || "");
  };
  const baseline = await capture({});
  assert.equal(await capture({ socraticTutor: false }), baseline);
  const enabled = await capture({ socraticTutor: true });
  assert.ok(enabled.includes(SOCRATIC_TUTOR_PROMPT));
  assert.ok(enabled.indexOf(SOCRATIC_TUTOR_PROMPT) < enabled.lastIndexOf("Now:"), "clock remains the last dynamic prompt paragraph");
  for (const unsupported of [
    { mode: "explain", subject: "math", socraticTutor: true },
    { mode: "chat", subject: "general", socraticTutor: true },
    { mode: "solve", subject: "math", phase: "question_extraction", socraticTutor: true },
    { mode: "chat", subject: "general", teammate: { version: 1, id: "teacher" }, socraticTutor: true },
  ]) {
    const prompt = await capture(unsupported);
    assert.equal(prompt.includes("## 苏格拉底导师模式"), false, JSON.stringify(unsupported));
  }
});
