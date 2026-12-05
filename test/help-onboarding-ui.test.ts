import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { createPortal } from "react-dom";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";
import { helpOnboardingStorageKey, readHelpOnboardingStatus } from "../src/help/OnboardingStorage.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { HelpOnboardingProvider: Provider, HelpOnboardingSurface: Surface } = await vite.ssrLoadModule("/src/help/OnboardingProvider.tsx");
const { HelpAccountActions: Actions } = await vite.ssrLoadModule("/src/help/OnboardingAccountActions.tsx");
const { default: useModalFocus } = await vite.ssrLoadModule("/src/ui/useModalFocus.ts");
const { MemoryRouter } = await vite.ssrLoadModule("react-router-dom");
test.after(() => vite.close());
let reduced = true;
const listeners = new Set<() => void>();
Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: reduced,
  addEventListener: (_type: string, fn: () => void) => listeners.add(fn),
  removeEventListener: (_type: string, fn: () => void) => listeners.delete(fn) }) });

function fixture(userId: string | null, blocker?: React.ReactNode) {
  return React.createElement(MemoryRouter, { future: { v7_startTransition: true, v7_relativeSplatPath: true } },
    React.createElement(Provider, { userId }, React.createElement("div", { className: "msc-app", "data-theme": "night" },
      React.createElement("textarea", { defaultValue: "my current question", "data-testid": "draft" }),
      React.createElement(Actions), blocker, React.createElement(Surface))));
}

async function key(key: string, shiftKey = false) {
  await act(async () => { document.dispatchEvent(new window.KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true })); });
}

test("first guide paginates through four steps, finishes without navigation or changing the question, and stays closed after remount", async () => {
  const userId = "ui-complete";
  window.localStorage.removeItem(helpOnboardingStorageKey(userId)!);
  const view = await mount(() => fixture(userId));
  try {
    assert.equal(view.find('[role="dialog"]').closest(".msc-app")?.getAttribute("data-theme"), "night");
    assert.equal(document.activeElement, view.find(".help-onboarding-step h2"));
    const titles: string[] = [];
    for (let step = 0; step < 4; step++) {
      titles.push(view.find(".help-onboarding-step h2").textContent!);
      assert.match(view.find(".help-onboarding-progress").textContent!, new RegExp(String(step + 1)));
      assert.equal(document.activeElement, view.find(".help-onboarding-step h2"));
      const dialog = view.find(".help-onboarding-dialog") as HTMLElement;
      assert.equal(dialog.scrollTop, 0, "a new step starts at its heading inside the dialog");
      assert.equal(view.findAll(".help-onboarding-nodes .msc-node-mark").length, 0);
      assert.doesNotMatch(view.find(".help-onboarding-step").textContent!, /联机|房间|邀请码/);
      dialog.scrollTop = 120;
      await view.click(".help-onboarding-next");
    }
    assert.deepEqual(titles, ["做题方法", "老师是谁", "队友是什么", "开做"]);
    assert.equal(view.findAll(".help-onboarding-nodes").length, 0);
    assert.equal(view.findAll('[role="dialog"]').length, 0);
    assert.equal(readHelpOnboardingStatus(userId).status, "completed");
    assert.equal((view.find('[data-testid="draft"]') as HTMLTextAreaElement).value, "my current question");
    assert.equal(window.location.pathname, "/");
  } finally { view.unmount(); }
  const again = await mount(() => fixture(userId));
  try { assert.equal(again.findAll('[role="dialog"]').length, 0); } finally { again.unmount(); }
});

test("guide copy introduces the shared teacher and AI teammates without a multiplayer step", async () => {
  const userId = "ui-copy-contract";
  window.localStorage.removeItem(helpOnboardingStorageKey(userId)!);
  const view = await mount(() => fixture(userId));
  try {
    await view.click(".help-onboarding-next");
    assert.match(view.find(".help-onboarding-body").textContent!, /主页最上面就是老师.*做题、讲题和队友群里.*同一位 AI 老师.*学习记忆.*学习阶段/);
    assert.doesNotMatch(view.find(".help-onboarding-step").textContent!, /联机|房间|邀请码/);
    await view.click(".help-onboarding-next");
    assert.match(view.find(".help-onboarding-body").textContent!, /AI 同学，不是老师.*Free（免费）.*一对一.*Pro.*群聊/);
    assert.doesNotMatch(view.find(".help-onboarding-step").textContent!, /联机|房间|邀请码/);
    await view.click(".help-onboarding-next");
    assert.match(view.find(".help-onboarding-step .help-onboarding-detail").textContent!, /题目保留.*重开引导.*老师会慢慢记住你的学习情况.*「我的」→「AI 记住的内容」/);
    assert.doesNotMatch(view.find(".help-onboarding-dialog").textContent!, /联机|邀请码/);
  } finally { view.unmount(); }
});

test("registered English guide and help copy keep the teacher, teammate and multiplayer distinctions", async () => {
  for (const name of ["onboarding", "help", "teammates", "teammatesPage", "multiplayer"]) {
    await vite.ssrLoadModule(`/src/copy/${name}.ts`);
  }
  const { registeredCopies } = await vite.ssrLoadModule("/shared/i18n.ts") as typeof import("../shared/i18n.ts");
  const guide = registeredCopies().get("onboarding")?.en as { steps: { title: string; body: string; note: string }[] };
  const help = registeredCopies().get("help")?.en as { sections: Record<string, { title: string; paragraphs: string[] }> };
  const teammates = registeredCopies().get("teammates")?.en as { addFirstHint: string };
  const multiplayer = registeredCopies().get("multiplayer")?.en as { noRooms: string };
  assert.deepEqual(guide.steps.map(step => step.title), ["How to solve", "Who is the teacher?", "What are teammates?", "Get started"]);
  assert.match(guide.steps[1]!.body, /Home is where you find the teacher.*teammate groups.*same AI teacher.*learning memories.*learning stage/);
  assert.match(guide.steps[3]!.note, /gradually remembers.*My account → What AI remembers/);
  for (const step of guide.steps) assert.doesNotMatch(`${step.title} ${step.body} ${step.note}`, /multiplayer|invite code|room/i);
  assert.match(help.sections.multiplayer!.paragraphs[0]!, /After meeting real classmates.*AI group chats/);
  assert.match(teammates.addFirstHint, /AI classmates.*not teachers/);
  assert.match(multiplayer.noRooms, /real classmates.*AI group chats/);
});

test("reopening starts at step one, keyboard focus wraps, Escape skips and restores the trigger", async () => {
  const userId = "ui-keyboard";
  window.localStorage.setItem(helpOnboardingStorageKey(userId)!, '{"version":1,"status":"skipped"}');
  const view = await mount(() => fixture(userId));
  try {
    const trigger = view.find(".help-onboarding-reopen") as HTMLButtonElement;
    trigger.focus();
    await view.click(".help-onboarding-reopen");
    assert.equal(document.activeElement, view.find(".help-onboarding-step h2"));
    (view.find(".help-onboarding-skip") as HTMLButtonElement).focus();
    await key("Tab", true);
    assert.equal(document.activeElement, view.find(".help-onboarding-next"));
    await key("Tab");
    assert.equal(document.activeElement, view.find(".help-onboarding-skip"));
    await view.click(".help-onboarding-next");
    await view.click(".help-onboarding-next");
    await view.click(".help-onboarding-previous");
    assert.equal(view.find(".help-onboarding-step h2").textContent, "老师是谁");
    assert.match(view.find(".help-onboarding-body").textContent!, /同一位 AI 老师.*共用老师人设与学习记忆/);
    assert.equal(view.findAll(".help-onboarding-nodes").length, 0);
    await key("Escape");
    assert.equal(view.findAll('[role="dialog"]').length, 0);
    assert.equal(document.activeElement, trigger);
    assert.equal(readHelpOnboardingStatus(userId).status, "skipped");
    await view.click(".help-onboarding-reopen");
    assert.equal(view.find(".help-onboarding-progress").textContent, "第 1 / 4 步");
    assert.equal(view.find(".help-onboarding-account-actions a").getAttribute("href"), "/help");
  } finally { view.unmount(); }
});

test("account switches isolate skips and completion even without a caller key", async () => {
  for (const userId of ["ui-account-a", "ui-account-b"]) window.localStorage.removeItem(helpOnboardingStorageKey(userId)!);
  let userId: string | null = "ui-account-a";
  const view = await mount(() => fixture(userId));
  try {
    await view.click(".help-onboarding-skip");
    userId = "ui-account-b"; await view.rerender();
    assert.equal(view.findAll('[role="dialog"]').length, 1);
    for (let step = 0; step < 4; step++) await view.click(".help-onboarding-next");
    userId = "ui-account-a"; await view.rerender();
    assert.equal(view.findAll('[role="dialog"]').length, 0);
    assert.equal(readHelpOnboardingStatus("ui-account-a").status, "skipped");
    assert.equal(readHelpOnboardingStatus("ui-account-b").status, "completed");
    userId = null; await view.rerender();
    assert.equal(view.findAll('[role="dialog"]').length, 0);
    assert.equal(view.findAll(".help-onboarding-account").length, 0);
  } finally { view.unmount(); }
});

test("corrupt saved state shows a friendly explanation and can be skipped", async () => {
  const userId = "ui-corrupt";
  window.localStorage.setItem(helpOnboardingStorageKey(userId)!, "{broken");
  const view = await mount(() => fixture(userId));
  try {
    assert.match(view.find(".help-onboarding-storage").textContent!, /格式有误/);
    await view.click(".help-onboarding-skip");
    assert.equal(readHelpOnboardingStatus(userId).status, "skipped");
  } finally { view.unmount(); }
});

test("blocked storage still allows skipping and displays a dismissible saving notice", async () => {
  const prototype = Object.getPrototypeOf(window.localStorage) as Storage;
  const getItem = prototype.getItem;
  const setItem = prototype.setItem;
  prototype.getItem = () => { throw new Error("blocked"); };
  prototype.setItem = () => { throw new Error("quota"); };
  const view = await mount(() => fixture("ui-blocked"));
  try {
    assert.match(view.find(".help-onboarding-storage").textContent!, /读不出来/);
    await key("Escape");
    assert.equal(view.findAll('[role="dialog"]').length, 0);
    assert.match(view.find(".help-onboarding-notice").textContent!, /没能保存/);
    assert.equal((view.find('[data-testid="draft"]') as HTMLTextAreaElement).value, "my current question");
    await view.rerender();
    assert.equal(view.findAll('[role="dialog"]').length, 0);
    await view.click(".help-onboarding-notice button");
    assert.equal(view.findAll(".help-onboarding-notice").length, 0);
  } finally { view.unmount(); prototype.getItem = getItem; prototype.setItem = setItem; }
});

for (const role of ["dialog", "alertdialog"]) {
  test(`guide waits for an existing ${role} to close without a timer`, async () => {
    const userId = `ui-wait-${role}`;
    window.localStorage.removeItem(helpOnboardingStorageKey(userId)!);
    let blocked = true;
    const view = await mount(() => fixture(userId, blocked ? React.createElement("div", { role, "data-testid": "existing-dialog" }, React.createElement("button", null, "existing action")) : null));
    try {
      assert.equal(view.findAll(".help-onboarding-dialog").length, 0);
      blocked = false; await view.rerender();
      assert.equal(view.findAll(".help-onboarding-dialog").length, 1);
      assert.equal(document.activeElement, view.find(".help-onboarding-step h2"));
      assert.equal(readHelpOnboardingStatus(userId).status, null);
    } finally { view.unmount(); }
  });
}

test("guide also waits for existing dialogs portaled outside the app", async () => {
  const userId = "ui-body-dialog";
  window.localStorage.removeItem(helpOnboardingStorageKey(userId)!);
  const other = document.createElement("div");
  other.setAttribute("role", "dialog");
  document.body.appendChild(other);
  const view = await mount(() => fixture(userId));
  try {
    assert.equal(view.findAll(".help-onboarding-dialog").length, 0);
    await act(async () => { other.remove(); });
    await view.rerender();
    assert.equal(view.findAll(".help-onboarding-dialog").length, 1);
  } finally { view.unmount(); other.remove(); }
});

for (const reducedPreference of [false, true]) for (const portal of [false, true]) {
test(`late dialog preserves focus, guide step and original trigger (reduced=${reducedPreference}, portal=${portal})`, async () => {
  const userId = `ui-new-dialog-${String(reducedPreference)}-${String(portal)}`;
  window.localStorage.setItem(helpOnboardingStorageKey(userId)!, '{"version":1,"status":"completed"}');
  document.documentElement.style.setProperty("--dur", "20ms");
  reduced = reducedPreference;
  function OtherDialog() {
    const ref = useModalFocus(true);
    return React.createElement("div", { role: "dialog", ref, "data-testid": "other-modal" }, React.createElement("button", { "data-testid": "other-action" }, "another action"));
  }
  let blocked = false;
  const view = await mount(() => fixture(userId, blocked ? portal
    ? createPortal(React.createElement(OtherDialog), document.body) : React.createElement(OtherDialog) : null));
  try {
    (view.find(".help-onboarding-reopen") as HTMLButtonElement).focus();
    await view.click(".help-onboarding-reopen");
    await view.click(".help-onboarding-next");
    await view.click(".help-onboarding-next");
    blocked = true; await view.rerender();
    if (!reducedPreference) await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
    assert.equal(view.findAll(".help-onboarding-dialog").length, 0);
    assert.ok(document.activeElement === view.find('[data-testid="other-action"]'), "the late dialog must keep focus after the guide releases its trap");
    blocked = false; await view.rerender();
    assert.equal(view.findAll(".help-onboarding-dialog").length, 1);
    assert.equal(view.find(".help-onboarding-progress").textContent, "第 3 / 4 步");
    await key("Escape");
    assert.ok(document.activeElement === view.find(".help-onboarding-reopen"), "finishing a resumed guide must restore its original trigger");
    await view.click(".help-onboarding-reopen");
    assert.equal(view.find(".help-onboarding-progress").textContent, "第 1 / 4 步");
  } finally { view.unmount(); reduced = true; document.documentElement.style.removeProperty("--dur"); }
});
}

test("reduced motion switches an exiting guide to immediate removal and releases focus", async () => {
  const userId = "ui-reduced";
  window.localStorage.setItem(helpOnboardingStorageKey(userId)!, '{"version":1,"status":"completed"}');
  document.documentElement.style.setProperty("--dur", "50ms");
  reduced = false;
  const view = await mount(() => fixture(userId));
  try {
    (view.find(".help-onboarding-reopen") as HTMLButtonElement).focus();
    await view.click(".help-onboarding-reopen");
    await key("Escape");
    assert.equal(view.find(".help-onboarding-layer").getAttribute("data-presence"), "exit");
    assert.ok(view.find(".help-onboarding-layer").hasAttribute("inert"));
    assert.equal(document.activeElement, view.find(".help-onboarding-reopen"));
    await act(async () => { reduced = true; listeners.forEach(notify => notify()); });
    assert.equal(view.findAll(".help-onboarding-dialog").length, 0);
  } finally { view.unmount(); reduced = true; document.documentElement.style.removeProperty("--dur"); }
});
