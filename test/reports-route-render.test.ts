import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { PassThrough } from "node:stream";
import { renderToPipeableStream } from "react-dom/server";
import { createServer } from "vite";
import { mount } from "./support-dom.ts";
import { buildLearningReport } from "../src/report/reportModel.ts";

type ReportStats = {
  dueCount: number;
  masteredList: Array<{ id: string }>;
  weekAdded: number;
  classifiedTopicCount: number;
  totalCount: number;
  classifiedReasonCount: number;
  classifiedActiveTopicCount: number;
  classifiedActiveReasonCount: number;
  activeList: Array<Record<string, unknown>>;
  chapterRanking: Array<Record<string, unknown>>;
  chapterData: Array<Record<string, unknown>>;
  unclassifiedTopicCount: number;
  categoryData: Array<Record<string, unknown>>;
  unclassifiedReasonCount: number;
  reasonDetailRanking: Array<Record<string, unknown>>;
  reasonDetailData: Array<Record<string, unknown>>;
  struggling: Array<Record<string, unknown>>;
};

function reportStats(): ReportStats {
  const entry = {
    id: "entry-1",
    subject: "physics",
    problem: "求一次函数的解析式",
    chapter: "函数",
    category: "计算错了",
    reason: "计算错误",
    reviewCount: 1,
  };
  return {
    dueCount: 1,
    masteredList: [{ id: "mastered-1" }],
    weekAdded: 1,
    classifiedTopicCount: 1,
    totalCount: 1,
    classifiedReasonCount: 1,
    classifiedActiveTopicCount: 1,
    classifiedActiveReasonCount: 1,
    activeList: [entry],
    chapterRanking: [{ name: "函数", count: 1 }],
    chapterData: [{ name: "函数", count: 1, fill: "#D4714E" }],
    unclassifiedTopicCount: 0,
    categoryData: [{ name: "计算错了", count: 1, fill: "#D4714E" }],
    unclassifiedReasonCount: 0,
    reasonDetailRanking: [],
    reasonDetailData: [],
    struggling: [entry],
  };
}

function reportRouteProps() {
  const noop = () => {};
  const stats = reportStats();
  const entries = stats.activeList;
  return {
    onBack: noop,
    SUBJECTS: { physics: { label: "物理" } },
    subject: "physics",
    SCIENCE_SUBJECTS: ["physics", "chemistry", "biology"],
    scienceSubjectEntries: entries,
    subjectEntries: entries,
    subjectStats: stats,
    scienceStats: stats,
    chart: {
      grid: "#d9d2c7",
      tick: "#6f685e",
      tooltipBg: "#fffaf4",
      tooltipInk: "#26221e",
    },
    REPORT_TOP_LIMIT: 5,
    percentFor: () => 100,
    topicLabelFor: () => "函数",
    reasonLabelFor: () => "计算错误",
    resetAll: noop,
    ReportRankingList: ({ rows }: { rows: Array<Record<string, unknown>> }) =>
      React.createElement("div", { "data-testid": "report-ranking-list" }, `${rows.length}`),
    entitlement: { accessMode: "site_free" },
    historySessions: [],
    flashcards: [],
    accessToken: "test-token",
    refreshSession: noop,
    clearSession: noop,
    refreshEntitlement: noop,
  };
}

async function renderToHtml(element: React.ReactElement): Promise<string> {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  let renderError: unknown = null;
  const html = new Promise<string>((resolve, reject) => {
    output.on("data", (chunk: Buffer) => chunks.push(chunk));
    output.on("end", () => {
      if (renderError) reject(renderError);
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
  let stream: ReturnType<typeof renderToPipeableStream>;
  stream = renderToPipeableStream(element, {
    onAllReady: () => stream.pipe(output),
    onShellError: (error) => {
      renderError = error;
      output.end();
    },
    onError: (error) => {
      renderError ||= error;
    },
  });
  return html;
}

test("ReportsRoute 能真实加载并渲染 ReportPage，而不是只通过 route source scan", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom" });
  try {
    const { ReportsRoute } = await vite.ssrLoadModule("/src/app/routePages.tsx");
    const rendered = await renderToHtml(
      React.createElement(ReportsRoute, reportRouteProps()),
    );

    assert.match(rendered, /数据报告/);
    assert.match(rendered, /本期概览/);
    assert.match(rendered, /累计错题/);
    assert.match(rendered, /章节分布/);
    assert.match(rendered, /学习状态分析/);
    assert.match(rendered, /report-ranking-list/);
  } finally {
    await vite.close();
  }
});

test("报告证据和下一步动作会把选定的真实记录 ID 交给页面接线", async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  let view: Awaited<ReturnType<typeof mount>> | undefined;
  try {
    const { default: LearningReportLetter } = await vite.ssrLoadModule("/src/report/LearningReportLetter.tsx");
    const report = buildLearningReport({
      now: "2026-09-14",
      entries: [{
        id: "entry-action-1",
        problem: "求一次函数的解析式",
        status: "active",
        nextReview: "2026-09-13",
        dateAdded: "2026-09-01",
        stuckPoint: { text: "不会列出方程", source: "student", confirmed: true },
      }],
    });
    const actions: Array<{ action: string; entityId: string }> = [];
    view = await mount(() => React.createElement(LearningReportLetter, {
      report,
      onAction: (action: string, target: { entityId: string }) => actions.push({ action, entityId: target.entityId }),
    }));

    const evidence = view.find(".msc-report-letter-evidence-button");
    assert.match(evidence.textContent || "", /重做这道题/);
    await view.click(".msc-report-letter-evidence-button");
    assert.deepEqual(actions[0], { action: "redo", entityId: "entry-action-1" });

    await view.click(".msc-report-letter-action button");
    assert.deepEqual(actions[1], { action: "redo", entityId: "entry-action-1" });
  } finally {
    view?.unmount();
    await vite.close();
  }
});
