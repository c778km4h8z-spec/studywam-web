import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { mount } from "./support-dom.ts";

const state = {
  user: { id: "student", user_metadata: {} },
  calls: [] as string[],
  saveFails: false,
  refreshFails: false,
  auth: {
    async updateUser() {
      state.calls.push("save");
      return { error: state.saveFails ? new Error("save failed") : null };
    },
    async refreshSession() {
      state.calls.push("refresh");
      if (state.refreshFails) throw new Error("offline");
      return { error: null };
    },
  },
};
(globalThis as Record<string, unknown>).__stageRefreshTest = state;
const vite = await createServer({
  server: { middlewareMode: true }, appType: "custom", logLevel: "silent",
  plugins: [{ name: "stage-auth-fixture", enforce: "pre", load(id) {
    if (id.endsWith("/src/auth/AuthContext.tsx")) return "export const useAuth = () => ({ user: globalThis.__stageRefreshTest.user });";
    if (id.endsWith("/src/auth/supabase.ts")) return "export const supabase = { auth: globalThis.__stageRefreshTest.auth };";
  } }],
});
const { default: LearningStageSettings } = await vite.ssrLoadModule("/src/account/LearningStageSettings.tsx");
test.after(async () => { await vite.close(); delete (globalThis as Record<string, unknown>).__stageRefreshTest; });
test.beforeEach(() => { state.calls = []; state.saveFails = false; state.refreshFails = false; });

test("saving the learning stage refreshes the session after the profile update", async () => {
  const ui = await mount(() => createElement(LearningStageSettings));
  try {
    await ui.click('input[value="university"]'); await ui.click('button[type="submit"]');
    assert.deepEqual(state.calls, ["save", "refresh"]);
    assert.equal(ui.findAll('[role="alert"]').length, 0);
    assert.equal(ui.findAll('[role="status"]').length, 1); // saved banner
  } finally { ui.unmount(); }
});

test("failed profile saves never refresh the session", async () => {
  state.saveFails = true;
  const ui = await mount(() => createElement(LearningStageSettings));
  try {
    await ui.click('input[value="university"]'); await ui.click('button[type="submit"]');
    assert.deepEqual(state.calls, ["save"]);
    assert.equal(ui.findAll('[role="alert"]').length, 0);
    assert.equal(ui.findAll('[role="status"]').length, 1);
  } finally { ui.unmount(); }
});

test("refresh failure preserves a successful save", async () => {
  state.refreshFails = true;
  const ui = await mount(() => createElement(LearningStageSettings));
  try {
    await ui.click('input[value="university"]'); await ui.click('button[type="submit"]');
    assert.deepEqual(state.calls, ["save", "refresh"]);
    assert.equal(ui.findAll('[role="alert"]').length, 0);
    assert.equal(ui.findAll('[role="status"]').length, 1); // saved banner
  } finally { ui.unmount(); }
});

// The same guidance is appended to teacher prompts for every stage, including unset stages.
test("new topics check understanding at every stage before using the concept", async () => {
  const { learningStagePrompt } = await import("../cloudflare/compat/_lib/conversation-prompts.ts");
  for (const stage of [undefined, "primary", "middle", "high", "university"]) {
    const prompt = learningStagePrompt(stage);
    for (const rule of [/不等于学生已掌握该学段的每个概念/, /进入新话题/, /先用一句话确认/, /study-choices/, /学过，记得 \/ 学过，忘了 \/ 没学过/, /先用大白话讲清概念和一个例子/, /再问一个简单问题确认懂了/, /不要拿学生正要学的那个知识点反问他/, /按情况灵活选用/, /优先于学科要点/]) assert.match(prompt, rule, String(stage));
  }
  const university = learningStagePrompt("university");
  assert.match(university, /每个新术语首次出现都要解释/);
  assert.match(university, /先确认是否学过/);
  assert.match(university, /不默认学生熟悉本专业以外的概念/);
});
