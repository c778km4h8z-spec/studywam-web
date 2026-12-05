import { readAppFile, readSource } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import React, { act, useState } from "react";
import { createServer } from "vite";
import { mount, window } from "./support-dom.ts";

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: NotebookPicker } = await vite.ssrLoadModule("/src/notebooks/NotebookPicker.tsx");
const { defaultNotebookForPicker } = await vite.ssrLoadModule("/src/notebooks/useNotebookPicker.ts");
test.after(() => vite.close());

const now = "2026-09-17T00:00:00.000Z";
const books = [
  { id: "nb-physics", name: "物理", cover: "ruled", sections: [], sortOrder: 1, createdAt: now, updatedAt: now },
  { id: "nb-math", name: "数学", cover: "grid", sections: [{ id: "section-functions", name: "函数", sortOrder: 0 }], sortOrder: 0, createdAt: now, updatedAt: now },
];

const request = { subjectKey: "math", subjectName: "数学" };

test("选择书本默认优先当前入口、上次使用、同学科名，最后才取第一本", () => {
  assert.equal(defaultNotebookForPicker(books, { ...request, preferredNotebookId: "nb-physics" }, "nb-math")?.id, "nb-physics");
  assert.equal(defaultNotebookForPicker(books, request, "nb-physics")?.id, "nb-physics");
  assert.equal(defaultNotebookForPicker(books, request, "missing")?.id, "nb-math");
  assert.equal(defaultNotebookForPicker(books, { subjectKey: "biology", subjectName: "生物" }, null)?.id, "nb-math");
});

test("选择书本可一起确认章节和错因，并展示上次使用提示", async () => {
  let confirmed: Record<string, unknown> | null = null;
  const view = await mount(() => React.createElement(NotebookPicker, {
    request,
    notebooks: books,
    lastNotebookId: "nb-math",
    reasons: ["审题错误", "计算错了"],
    onCreate: () => null,
    onCancel() {},
    onConfirm: (choice: Record<string, unknown>) => { confirmed = choice; },
  }));
  try {
    assert.match(view.find(".msc-notebook-picker").textContent || "", /上次存的是「数学」/);
    assert.equal(view.find('.msc-notebook-picker-book[aria-pressed="true"]').textContent?.trim(), "数学");
    const selects = view.findAll("select") as HTMLSelectElement[];
    await act(async () => {
      selects[0].value = "section-functions";
      selects[0].dispatchEvent(new window.Event("change", { bubbles: true }));
      selects[1].value = "计算错了";
      selects[1].dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await view.click(".msc-notebook-modal-actions .msc-btn-primary");
    assert.deepEqual(confirmed, {
      notebookId: "nb-math",
      notebookName: "数学",
      sectionId: "section-functions",
      reason: "计算错了",
    });
  } finally { view.unmount(); }
});

test("空书架直接显示建第一本，名称预填当前学科并在建成后确认保存", async () => {
  let created = "";
  let confirmed: Record<string, unknown> | null = null;
  const view = await mount(() => React.createElement(NotebookPicker, {
    request,
    notebooks: [],
    lastNotebookId: null,
    reasons: [],
    onCancel() {},
    onCreate: (name: string) => {
      created = name;
      return { id: "nb-first", name, cover: "ruled", sections: [], sortOrder: 0, createdAt: now, updatedAt: now };
    },
    onConfirm: (choice: Record<string, unknown>) => { confirmed = choice; },
  }));
  try {
    assert.match(view.find(".msc-notebook-picker").textContent || "", /建第一本/);
    assert.equal((view.find('input.msc-input') as HTMLInputElement).value, "数学");
    assert.equal(view.find(".msc-notebook-modal-actions .msc-btn-primary").textContent, "新建并存入");
    await view.click(".msc-notebook-modal-actions .msc-btn-primary");
    assert.equal(created, "数学");
    assert.deepEqual(confirmed, { notebookId: "nb-first", notebookName: "数学", sectionId: null, reason: "" });
  } finally { view.unmount(); }
});

test("关闭选择书本对话框只触发取消，不确认任何保存", async () => {
  let cancelled = 0;
  let confirmed = 0;
  function Harness() {
    const [open, setOpen] = useState(false);
    return React.createElement(React.Fragment, null,
      React.createElement("button", { type: "button", className: "picker-trigger", onClick: () => setOpen(true) }, "存进书本"),
      open && React.createElement(NotebookPicker, {
        request,
        notebooks: books,
        lastNotebookId: null,
        reasons: [],
        onCreate: () => null,
        onCancel: () => { cancelled += 1; setOpen(false); },
        onConfirm: () => { confirmed += 1; setOpen(false); },
      }),
    );
  }
  const view = await mount(() => React.createElement(Harness));
  try {
    const trigger = view.find(".picker-trigger") as HTMLButtonElement;
    trigger.focus();
    await view.click(".picker-trigger");
    await view.click(".msc-notebook-modal-backdrop");
    assert.equal(cancelled, 1);
    assert.equal(confirmed, 0);
    assert.equal(document.activeElement, trigger);
  } finally { view.unmount(); }
});

test("选择书本弹层挂在应用顶层，避开滚动页面与底栏的层叠限制", async () => {
  const app = document.createElement("div");
  app.className = "msc-app";
  app.dataset.theme = "night";
  app.innerHTML = '<main class="msc-page"></main><nav class="msc-nav"></nav>';
  document.body.append(app);
  const view = await mount(() => React.createElement(NotebookPicker, {
    request, notebooks: books, lastNotebookId: null, reasons: [],
    onCreate: () => null, onConfirm() {}, onCancel() {},
  }));
  try {
    const layer = app.querySelector(".msc-notebook-modal-layer");
    assert.ok(layer);
    assert.equal(layer.parentElement, app);
    assert.equal(layer.closest(".msc-page"), null);
    assert.equal(layer.closest("[data-theme]")?.getAttribute("data-theme"), "night");
  } finally { view.unmount(); app.remove(); }
});

test("六类保存入口统一经过选择器，批量检查复用同一本且旧的存后分类框已移除", async () => {
  const [app, solvePage, cardGenerator, explainPage] = await Promise.all([
    readAppFile(),
    readFile(new URL("../src/solve/SolvePage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/flashcards/CardGenerator.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/explain/ExplainPage.tsx", import.meta.url), "utf8"),
  ]);
  const wrongActions = await readSource("src/wrongBook/useWrongBookActions.ts");
  const historyActions = await readSource("src/history/useHistoryActions.ts");
  const wrongRoute = await readSource("src/app/runtime/routes/wrongBook.ts");
  assert.match(app, /useWrongBookActions\(/);
  assert.match(app, /useHistoryActions\(/);
  assert.match(app, /buildWrongBookRouteProps\(/);
  assert.match(wrongActions, /const addEntry = async[\s\S]*notebookPicker\.request\([\s\S]*if \(!pickerChoice\) return null/);
  assert.match(wrongRoute, /const saveCurrentProblem|addEntry: addManualWrongBookEntry/);
  assert.match(historyActions, /handleAddHistoryToWrongBook[\s\S]*entryId = await addEntry/);
  assert.match(wrongActions, /addGeneratedPracticeQuestion[\s\S]*await addEntry/);
  assert.match(app, /saveGeneratedCardsToNotebook[\s\S]*notebookPicker\.request/);
  assert.match(wrongActions, /saveExplainMissedPoint[\s\S]*return addEntry/);
  assert.match(explainPage, /const savedEntryId = await saveExplainMissedPoint\(text\)[\s\S]*if \(!savedEntryId\) return/);
  assert.match(wrongActions, /batch-check:\$\{historySessionId\}/);
  assert.match(cardGenerator, /await onSave\(/);
  assert.doesNotMatch(solvePage, /完善错题信息/);
});

test("讲题遗漏点取消书本选择后可重试，确认后才显示已存", async () => {
  const { default: ExplainPage } = await vite.ssrLoadModule("/src/explain/ExplainPage.tsx");
  const { default: useNotebookPicker } = await vite.ssrLoadModule("/src/notebooks/useNotebookPicker.ts");
  let writes = 0;
  const noop = () => {};
  function Harness() {
    const picker = useNotebookPicker({ notebooks: books, lastNotebookId: "nb-math", persistLastNotebook: () => true });
    return React.createElement(React.Fragment, null,
      React.createElement(ExplainPage, {
        SUBJECTS: { math: { label: "数学" } }, subject: "math", entitlement: {},
        explainProblem: "解方程", explainImages: [], maxImagesThisTurn: 4,
        explainText: "我的步骤", explainFollowUpInput: "",
        explainFeedback: JSON.stringify({ verdict: "需要补充", correct: [], missed: ["检验根"], next: "检验" }),
        handleTabChange: noop, setExplainProblem: noop, handleExplainImageSelect: noop,
        setExplainImages: noop, setExplainText: noop, handleCheckExplain: noop,
        onToggleExplainSessionCompleted: noop, setExplainFollowUpInput: noop,
        handleExplainFollowUp: noop, onStopExplain: noop,
        UsageBlockedNotice: () => null, VoiceInputButton: () => null,
        MathText: ({ text }: { text: string }) => React.createElement("span", null, text),
        saveExplainMissedPoint: async () => {
          const choice = await picker.request(request);
          if (!choice) return null;
          writes += 1;
          return "saved-entry";
        },
      }),
      picker.requestState && React.createElement(NotebookPicker, {
        request: picker.requestState, notebooks: books, lastNotebookId: "nb-math", reasons: [],
        onCreate: () => null, onCancel: picker.cancel, onConfirm: picker.confirm,
      }),
    );
  }
  const view = await mount(() => React.createElement(Harness));
  try {
    const openSave = async () => {
      await view.click(".msc-missed-item-actions .msc-action-menu-trigger");
      return ".msc-action-menu [role=menuitem]";
    };
    await view.click(await openSave());
    assert.ok(view.find(".msc-notebook-picker"));
    await view.click(".msc-notebook-modal-backdrop");
    assert.equal(writes, 0);
    const retry = await openSave();
    assert.equal(view.find(retry).textContent?.trim(), "存进书本");
    assert.equal((view.find(retry) as HTMLButtonElement).disabled, false);
    await view.click(retry);
    await view.click(".msc-notebook-modal-actions .msc-btn-primary");
    assert.equal(writes, 1);
    const saved = await openSave();
    assert.equal(view.find(saved).textContent?.trim(), "已存 ✓");
    assert.equal((view.find(saved) as HTMLButtonElement).disabled, true);
  } finally { view.unmount(); }
});
