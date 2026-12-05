import test from "node:test";
import assert from "node:assert/strict";
import React, { act, StrictMode, Suspense, startTransition, useState } from "react";
import { createServer } from "vite";
import { EMPTY_PROFILE_VALUES, STUDENT_PLAN_LIMITS } from "../shared/studentPlan.ts";
import { renderToHtml } from "./support-route-render.ts";
import { mount } from "./support-dom.ts";
const state = {
  enabled: true,
  sessionUser: null as string | null,
  clears: 0,
  user: { id: "student-a", user_metadata: {} as Record<string, unknown> } as { id: string; user_metadata: Record<string, unknown> } | null,
  fetch: async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => new Response(),
  stageCalls: [] as string[],
};
(globalThis as Record<string, unknown>).__studentPlanTest = state;
const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent", plugins: [{ name: "student-plan-fixture", enforce: "pre", load(id) {
  if (id.endsWith("/src/auth/AuthContext.tsx")) return `export const useOptionalAuth = () => ({ user: globalThis.__studentPlanTest.user, accessToken: 'token', clearSession() { globalThis.__studentPlanTest.clears++; } }); export const useAuth = useOptionalAuth;`;
  if (id.endsWith("/src/auth/supabase.ts")) return `export const supabase = { auth: { async updateUser() { globalThis.__studentPlanTest.stageCalls.push('update'); return {error:null}; }, async refreshSession() { globalThis.__studentPlanTest.stageCalls.push('refresh'); return { data: { session: globalThis.__studentPlanTest.sessionUser ? { user: { id: globalThis.__studentPlanTest.sessionUser }, access_token: 'other-account-token' } : null }, error:null }; } } };`;
  if (id.endsWith("/src/studentPlan/studentPlanFeature.ts")) return `export let STUDENT_PLAN_ENABLED = true; export const setEnabled = value => { STUDENT_PLAN_ENABLED = value; };`;
} }] });
const [{ StudentProfileForm, default: StudentProfilePage }, { useStudentPlan }] = await Promise.all([
  vite.ssrLoadModule("/src/studentPlan/StudentProfilePage.tsx"), vite.ssrLoadModule("/src/studentPlan/useStudentPlan.ts"),
]);
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init) => state.fetch(input, init);
const profile = { ...EMPTY_PROFILE_VALUES, revision: 4, createdAt: "2026-10-24", updatedAt: "2026-10-24" };
const data = { profile, exams: [], tasks: [], limits: STUDENT_PLAN_LIMITS };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const stub = () => ({ data, profile, exams: [], tasks: [], limits: STUDENT_PLAN_LIMITS, error: "", loading: false, enabled: true, accountId: "student-a", refresh: async () => data, execute: async () => ({ exam: { id: "exam-1" } }), saveProfile: async () => ({ profile }) });
test.after(async () => { await vite.close(); globalThis.fetch = originalFetch; delete (globalThis as Record<string, unknown>).__studentPlanTest; });
test.beforeEach(() => { state.user = { id: "student-a", user_metadata: {} }; state.stageCalls = []; state.sessionUser = null; state.clears = 0; state.fetch = async () => json(data); });

test("SSR profile form exposes every editable field and portrait controls", async () => {
  const html = await renderToHtml(React.createElement(StudentProfileForm, { plan: stub() }));
  for (const label of ["学习档案", "年级", "数学教材版本", "地区", "每周学习分钟数", "学习目标", "最担心的科目", "担心的原因", "老师对你的了解", "关闭学习画像", "清空并关闭画像", "保存档案", "30", "300", "14", "90"]) assert.ok(html.includes(label), label);
});

test("real hook loads in StrictMode and returns profile, exams, tasks, limits", async () => {
  let result: ReturnType<typeof useStudentPlan>;
  function Probe() { result = useStudentPlan(true); return React.createElement("div", null, result.loading ? "loading" : result.profile?.revision); }
  const ui = await mount(() => React.createElement(StrictMode, null, React.createElement(Probe)));
  try { assert.equal(result!.profile.revision, 4); assert.deepEqual(result!.limits, STUDENT_PLAN_LIMITS); assert.deepEqual(result!.exams, []); assert.deepEqual(result!.tasks, []); assert.equal(ui.html(), "<div>4</div>"); } finally { ui.unmount(); }
});
test("hook is a network no-op when disabled or signed out", async () => {
  state.fetch = async () => assert.fail("no network");
  let enabled = false, result: ReturnType<typeof useStudentPlan>;
  function Probe() { result = useStudentPlan(enabled); return null; }
  const ui = await mount(() => React.createElement(Probe));
  try {
    assert.equal(await result!.saveProfile({ goal: "Goal" }), null);
    enabled = true; state.user = null; await ui.rerender();
    assert.equal(await result!.refresh(), null); assert.equal(await result!.execute({ action: "deleteTask", id: "id" }), null);
  } finally { ui.unmount(); }
});
test("switching accounts clears prior state and drops deferred old GET", async () => {
  let release: (response: Response) => void = () => {};
  state.fetch = async () => new Promise(resolve => { release = resolve; });
  let result: ReturnType<typeof useStudentPlan>;
  function Probe() { result = useStudentPlan(true); return null; }
  const ui = await mount(() => React.createElement(Probe));
  try {
    state.user = { id: "student-b", user_metadata: {} };
    state.fetch = async () => json({ ...data, profile: { ...profile, revision: 9 } });
    await ui.rerender(); assert.equal(result!.profile.revision, 9);
    await act(async () => { release(json(data)); await Promise.resolve(); });
    assert.equal(result!.profile.revision, 9); assert.equal(result!.accountId, "student-b");
  } finally { ui.unmount(); }
});
test("hook saves with current revision, refreshes, and conflict refresh enables retry", async () => {
  const calls: Record<string, unknown>[] = [];
  let revision = 4, conflict = true;
  state.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)); calls.push(body);
    if (body.action === "get") return json({ ...data, profile: { ...profile, revision } });
    if (conflict) { revision = 7; return json({ error: "Please refresh the current revision", reason: "stale_revision" }, 409); }
    assert.equal(body.revision, 7); revision = 8; return json({ profile: { ...profile, revision } });
  };
  let result: ReturnType<typeof useStudentPlan>;
  function Probe() { result = useStudentPlan(true); return null; }
  const ui = await mount(() => React.createElement(Probe));
  try {
    await assert.rejects(result!.saveProfile({ goal: "Goal" }), /Please refresh/);
    await act(async () => { await result!.refresh(); }); conflict = false;
    await act(async () => { await result!.saveProfile({ goal: "Goal" }); });
    assert.equal(result!.profile.revision, 8); assert.equal(calls.filter(call => call.action === "saveProfile")[0].revision, 4);
  } finally { ui.unmount(); }
});
test("the learning profile remains retryable after a failed load", async () => {
  state.fetch = async () => json({ error: "Unavailable" }, 503);
  const profilePage = await mount(() => React.createElement(StudentProfilePage));
  try {
    assert.match(profilePage.html(), /学习计划暂时没读到/); assert.doesNotMatch(profilePage.html(), /Unavailable/);
    state.fetch = async () => json(data); await profilePage.click(".student-plan-note button"); assert.match(profilePage.html(), /保存档案/);
  } finally { profilePage.unmount(); }
});

test("portrait clear saves null plus disabled, without rewriting unrelated profile fields", async () => {
  const patches: unknown[] = [];
  const portraitProfile = { ...profile, portrait: "Likes examples" };
  const plan = { ...stub(), profile: portraitProfile, saveProfile: async (patch: unknown) => { patches.push(patch); return { profile: { ...portraitProfile, portrait: null, portraitDisabled: true } }; } };
  const ui = await mount(() => React.createElement(StudentProfileForm, { plan }));
  try {
    await ui.click("fieldset > button");
    await ui.click("button[type=submit]");
    assert.deepEqual(patches, [{ portrait: null, portraitDisabled: true }]);
    assert.match(ui.html(), /档案已保存/);
  } finally { ui.unmount(); }
});

test("enabled settings expose the learning profile entry", async () => {
  const { default: MyPage } = await vite.ssrLoadModule("/src/account/MyPage.tsx");
  const { MemoryRouter } = await import("react-router-dom");
  const html = await renderToHtml(React.createElement(MemoryRouter, null, React.createElement(MyPage, { view: "settings", user: { id: "student-a" } })));
  assert.match(html, /学习档案/);
});

test("SDK session identity mismatch never borrows a new account token or clears its session", async () => {
  let calls = 0;
  state.sessionUser = "student-b";
  state.fetch = async (_input, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    if (body.action === "get") return json(data);
    return json({}, 401);
  };
  let result: ReturnType<typeof useStudentPlan>;
  function Probe() { result = useStudentPlan(true); return null; }
  const ui = await mount(() => React.createElement(Probe));
  try {
    await assert.rejects(result!.saveProfile({ goal: "Goal" }), (error: Error & { reason?: string }) => error.reason === "auth_session_expired");
    assert.equal(calls, 2); assert.equal(state.clears, 0);
  } finally { ui.unmount(); }
});

for (const [name, Component] of [["profile", StudentProfilePage]] as const) {
  test(`${name} shimmer disappears after successful or failed initial load`, async () => {
    for (const failure of [false, true]) {
      let release!: (response: Response) => void;
      state.fetch = async () => new Promise(resolve => { release = resolve; });
      const ui = await mount(() => React.createElement(Component));
      try {
        assert.equal(ui.findAll('.msc-loading-shimmer.is-profile[role="status"][aria-busy="true"]').length, 1);
        assert.match(ui.find('.msc-loading-shimmer').getAttribute('aria-label') || "", /加载|读取/);
        await act(async () => { release(failure ? json({ error: "Unavailable" }, 503) : json(data)); });
        assert.equal(ui.findAll('.msc-loading-shimmer').length, 0);
        // 读取失败不显示服务器原话；档案页只有一行小字和重试。
        assert.doesNotMatch(ui.html(), /Unavailable/);
        if (!failure) assert.match(ui.html(), /保存档案/);
        else {
          assert.match(ui.html(), /学习计划暂时没读到/); assert.match(ui.html(), /刷新后重试/);
          assert.equal(ui.findAll('[role="alert"]').length, 0); assert.equal(ui.findAll(".student-plan").length, 0, "不显示大框");
        }
      } finally { ui.unmount(); }
    }
  });
  test(`${name} renders nothing when feature flag is disabled`, async () => {
    const flags = await vite.ssrLoadModule("/src/studentPlan/studentPlanFeature.ts");
    flags.setEnabled(false);
    state.fetch = async () => assert.fail("disabled feature must not fetch");
    const ui = await mount(() => React.createElement(Component));
    try { assert.equal(ui.html(), ""); } finally { ui.unmount(); flags.setEnabled(true); }
  });
}

test("a suspended account render cannot strand the committed account in loading", async () => {
  let release!: (response: Response) => void;
  let signal!: AbortSignal;
  state.fetch = async (_input, init) => {
    signal = init!.signal!;
    return new Promise(resolve => { release = resolve; });
  };
  let switchAccount!: () => void;
  const suspended = new Promise<never>(() => {});
  function Probe({ suspend }: { suspend: boolean }) {
    const plan = useStudentPlan(true);
    if (suspend) throw suspended;
    return React.createElement("div", null, plan.loading ? "loading" : plan.profile?.revision);
  }
  function Harness() {
    const [suspend, setSuspend] = useState(false);
    switchAccount = () => setSuspend(true);
    return React.createElement(Suspense, { fallback: "fallback" }, React.createElement(Probe, { suspend }));
  }
  const ui = await mount(() => React.createElement(Harness));
  try {
    assert.equal(ui.html(), "<div>loading</div>");
    state.user = { id: "student-b", user_metadata: {} };
    await act(async () => { startTransition(switchAccount); });
    assert.equal(ui.html(), "<div>loading</div>");
    assert.equal(signal.aborted, false, "the committed account has not unmounted");
    state.user = { id: "student-a", user_metadata: {} };
    await act(async () => { release(json(data)); });
    assert.equal(ui.html(), "<div>4</div>", "an uncommitted render must not invalidate the active read");
  } finally { ui.unmount(); }
});

test("an older cancelled GET cannot end loading for a newer pending refresh", async () => {
  let cancel!: () => void;
  state.fetch = async () => new Promise((_resolve, reject) => { cancel = () => reject(new DOMException("Cancelled", "AbortError")); });
  let result: ReturnType<typeof useStudentPlan>;
  function Probe() { result = useStudentPlan(true); return null; }
  const ui = await mount(() => React.createElement(Probe));
  let release!: (response: Response) => void;
  try {
    state.fetch = async () => new Promise(resolve => { release = resolve; });
    let pending!: Promise<unknown>;
    await act(async () => { pending = result!.refresh(); });
    await act(async () => { cancel(); });
    assert.equal(result!.loading, true);
    await act(async () => { release(json(data)); await pending; });
    assert.equal(result!.loading, false);
    assert.equal(result!.profile.revision, 4);
  } finally { ui.unmount(); }
});

test("profile page keeps its loading placeholder while a slow read is still pending", async (t) => {
  const delays: Array<number | undefined> = [];
  const originalTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    delays.push(delay);
    return originalTimeout(callback, delay, ...args);
  });
  let release!: (response: Response) => void;
  state.fetch = async () => new Promise(resolve => { release = resolve; });
  const ui = await mount(() => React.createElement(StudentProfilePage));
  try {
    assert.equal(ui.findAll(".msc-loading-shimmer").length, 1);
    assert.equal(delays.includes(8_000), false);
    await act(async () => { release(json(data)); });
    assert.equal(ui.findAll(".msc-loading-shimmer").length, 0);
  } finally { ui.unmount(); }
});

test("StrictMode aborts the first read and only the replacement read can finish loading", async () => {
  const signals: AbortSignal[] = [];
  const releases: Array<(response: Response) => void> = [];
  state.fetch = async (_input, init) => {
    signals.push(init!.signal!);
    return new Promise(resolve => { releases.push(resolve); });
  };
  let result: ReturnType<typeof useStudentPlan>;
  function Probe() { result = useStudentPlan(true); return null; }
  const ui = await mount(() => React.createElement(StrictMode, null, React.createElement(Probe)));
  try {
    assert.equal(signals.length, 2);
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, false);
    await act(async () => { releases[0](json({ ...data, profile: { ...profile, revision: 99 } })); });
    assert.equal(result!.loading, true);
    assert.equal(result!.error, "");
    assert.equal(result!.data, null);
    await act(async () => { releases[1](json(data)); });
    assert.equal(result!.loading, false);
    assert.equal(result!.error, "");
    assert.equal(result!.profile.revision, 4);
  } finally { ui.unmount(); }
});

test("signing out aborts a pending read and stale refresh cannot restart loading", async () => {
  let signal!: AbortSignal;
  state.fetch = async (_input, init) => { signal = init!.signal!; return new Promise(() => {}); };
  let result: ReturnType<typeof useStudentPlan>;
  function Probe() { result = useStudentPlan(true); return null; }
  const ui = await mount(() => React.createElement(Probe));
  const oldRefresh = result!.refresh;
  try {
    assert.equal(result!.loading, true);
    state.user = null;
    state.fetch = async () => assert.fail("signed out or stale refresh must not fetch");
    await ui.rerender();
    assert.equal(signal.aborted, true);
    assert.equal(result!.loading, false);
    assert.equal(result!.data, null);
    assert.equal(result!.error, "");
    await act(async () => { assert.equal(await oldRefresh(), null); });
    assert.equal(result!.loading, false);
    assert.equal(result!.accountId, "");
  } finally { ui.unmount(); }
});

test("profile weekly presets persist through the manual form", async () => {
  const patches: unknown[] = [];
  const plan = { ...stub(), saveProfile: async (patch: unknown) => { patches.push(patch); return { profile: { ...profile, weeklyMinutes: 180 } }; } };
  const ui = await mount(() => React.createElement(StudentProfileForm, { plan }));
  try {
    await ui.click("fieldset .student-plan-actions button:nth-child(2)");
    assert.equal((ui.find('input[max="10080"]') as HTMLInputElement).value, "180");
    await ui.click('button[type="submit"]');
    assert.deepEqual(patches, [{ weeklyMinutes: 180 }]);
  } finally { ui.unmount(); }
});
