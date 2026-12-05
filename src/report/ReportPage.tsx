import "../paper-utility.css";
import Squiggle from "../ui/Squiggle.tsx";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ComponentType, Dispatch, SetStateAction } from "react";
import MaxLearningInsights, { type EntitlementLike, type MaxInsightEntry } from "./MaxLearningInsights.tsx";
import LearningReportLetter from "./LearningReportLetter.tsx";
import {
  buildLearningReport,
  type LearningReportAction,
  type LearningReportEvidence,
  type LearningReportNextStep,
} from "./reportModel.ts";
import type { AuthFailureCallback, AuthSessionGetter } from "../auth/sessionRequest.ts";
import { notebooksCopy } from "../copy/notebooks.ts";
import "./report.css";
import MathText from "../ui/MathText.tsx";
import { reportCopy } from "../copy/report.ts";
import { displayTerm } from "../i18n/terms.ts";

// 报告里的错题条目：本页只读 id/problem/reviewCount，其余字段（分类、复习状态等）
// 由 App 的 statsFor 使用，所以用索引签名放开。
interface ReportEntry {
  id: string;
  problem?: unknown;
  reviewCount?: number;
  [key: string]: unknown;
}

// 排名行：普通类型/原因行，或者 topWithRest 合并出的「其余类型」行。
interface RankingRow {
  name: string;
  count: number;
  fill: string;
  aggregate?: boolean;
  classCount?: number;
}

// App 的 statsFor 返回值；本页只用到列出的几项，其它字段（dueList/totalCount 等）也允许存在。
interface ReportStats {
  activeList: ReportEntry[];
  masteredList: ReportEntry[];
  dueCount: number;
  categoryData: RankingRow[];
  chapterData: RankingRow[];
  chapterRanking: RankingRow[];
  reasonDetailData: RankingRow[];
  reasonDetailRanking: RankingRow[];
  unclassifiedTopicCount: number;
  unclassifiedReasonCount: number;
  classifiedActiveTopicCount: number;
  classifiedActiveReasonCount: number;
  weekAdded: number;
  struggling: ReportEntry[];
  [key: string]: unknown;
}

interface ChartColors {
  grid: string;
  tick: string;
  tickSize: number;
  tooltipBg: string;
  tooltipInk: string;
  chapter: string[];
  cat: string[];
}

interface ReportRankingListProps {
  rows: RankingRow[];
  total: number;
  scrollable?: boolean;
}

type ReportTarget = LearningReportEvidence | LearningReportNextStep;

interface ReportPageProps {
  showScienceCombined?: boolean;
  SUBJECTS: Record<string, { label: string }>;
  subject: string;
  SCIENCE_SUBJECTS: string[];
  reportScienceView?: boolean;
  setReportScienceView: Dispatch<SetStateAction<boolean>>;
  scienceSubjectEntries: unknown[];
  subjectEntries: unknown[];
  reportStats: ReportStats;
  chart: ChartColors;
  showAllTopicTypes: boolean;
  setShowAllTopicTypes: Dispatch<SetStateAction<boolean>>;
  REPORT_TOP_LIMIT: number;
  percentFor: (count: number, total: number) => number;
  showAllReasonDetails: boolean;
  setShowAllReasonDetails: Dispatch<SetStateAction<boolean>>;
  topicLabelFor: (entry: ReportEntry) => string;
  reasonLabelFor: (entry: ReportEntry) => string;
  resetAll: () => void;
  ReportRankingList: ComponentType<ReportRankingListProps>;
  entitlement?: EntitlementLike;
  entries?: MaxInsightEntry[];
  historySessions?: unknown[];
  flashcards?: unknown[];
  accessToken: string;
  refreshSession?: AuthSessionGetter;
  clearSession?: AuthFailureCallback;
  refreshEntitlement?: () => void;
  onOpenReview?: () => void;
  onOpenWrongBook?: (entityId: string) => void;
  onOpenHistory?: (entityId: string) => void;
  onRedoWrongBook?: (entityId: string) => void;
  onPrepareCard?: (entityId: string) => void;
}

export default function ReportPage({
  showScienceCombined,
  SUBJECTS,
  subject,
  SCIENCE_SUBJECTS,
  reportScienceView,
  setReportScienceView,
  scienceSubjectEntries,
  subjectEntries,
  reportStats,
  chart,
  showAllTopicTypes,
  setShowAllTopicTypes,
  REPORT_TOP_LIMIT,
  percentFor,
  showAllReasonDetails,
  setShowAllReasonDetails,
  topicLabelFor,
  reasonLabelFor,
  resetAll,
  ReportRankingList,
  entitlement,
  entries,
  historySessions,
  flashcards,
  accessToken,
  refreshSession,
  clearSession,
  refreshEntitlement,
  onOpenReview,
  onOpenWrongBook,
  onOpenHistory,
  onRedoWrongBook,
  onPrepareCard,
}: ReportPageProps) {
  const reportEntries = showScienceCombined ? scienceSubjectEntries : subjectEntries;
  const reportSubjectKeys = showScienceCombined ? SCIENCE_SUBJECTS : [subject];
  const reportSubjectLabels = reportSubjectKeys.map((key) => SUBJECTS[key]?.label).filter(Boolean);
  const learningReport = buildLearningReport({
    entries: reportEntries,
    historySessions,
    flashcards,
    subjectKeys: reportSubjectKeys,
    subjectLabels: reportSubjectLabels,
  });
  const handleReportAction = (action: LearningReportAction, target?: ReportTarget) => {
    if (target && target.available === false) return;
    if (action === "review") onOpenReview?.();
    else if (action === "history") onOpenHistory?.(target?.entityId || "");
    else if (action === "redo") onRedoWrongBook?.(target?.entityId || "");
    else if (action === "card") onPrepareCard?.(target?.entityId || "");
    else onOpenWrongBook?.(target?.entityId || "");
  };

  return (
    <div className="paper-utility-page paper-report-page">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <p className="msc-label" style={{ margin: 0 }}>
          {reportCopy.pageHeading(showScienceCombined ? reportCopy.scienceCombined : displayTerm(SUBJECTS[subject].label))}
        </p>
        {SCIENCE_SUBJECTS.includes(subject) && (
          <div className="msc-subject-row" style={{ margin: 0 }}>
            <button
              className={"msc-subject-pill" + (!reportScienceView ? " active" : "")}
              onClick={() => setReportScienceView(false)}
            >
              {reportCopy.onlySubject(displayTerm(SUBJECTS[subject].label))}{!reportScienceView && <Squiggle width={42} />}
            </button>
            <button
              className={"msc-subject-pill" + (reportScienceView ? " active" : "")}
              onClick={() => setReportScienceView(true)}
            >
              {reportCopy.scienceToggle}{reportScienceView && <Squiggle width={42} />}
            </button>
          </div>
        )}
      </div>
      <LearningReportLetter report={learningReport} onAction={handleReportAction} />

      <details className="msc-report-support">
        <summary>{reportCopy.supportStats}</summary>

        <div className="msc-stats" style={{ marginTop: 14 }}>
          <div className="msc-stat">
            <div className="msc-stat-num">{reportEntries.length}</div>
            <div className="msc-stat-label">{reportCopy.totalMistakes}</div>
          </div>
          <div className="msc-stat">
            <div className="msc-stat-num">{reportStats.dueCount}</div>
            <div className="msc-stat-label">{reportCopy.dueToday}</div>
          </div>
          <div className="msc-stat">
            <div className="msc-stat-num">{reportStats.masteredList.length}</div>
            <div className="msc-stat-label">{reportCopy.mastered}</div>
          </div>
          <div className="msc-stat">
            <div className="msc-stat-num">{reportStats.weekAdded}</div>
            <div className="msc-stat-label">{reportCopy.addedThisWeek}</div>
          </div>
        </div>

        {reportStats.activeList.length > 0 ? (
          <>
            {reportStats.chapterRanking.length > 0 ? (
              <>
                <p className="msc-meta" style={{ marginBottom: 6 }}>{notebooksCopy.report.chapterDistribution(reportStats.classifiedActiveTopicCount)}</p>
                <div style={{ width: "100%", height: 210 }}>
                  <ResponsiveContainer>
                    <BarChart data={reportStats.chapterData} margin={{ top: 4, right: 8, left: -20, bottom: 12 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                      <XAxis
                        dataKey="name"
                        tick={{ fontSize: chart.tickSize, fill: chart.tick }}
                        tickFormatter={(value) => {
                          const label = String(value);
                          return label.length > 8 ? `${label.slice(0, 8)}…` : label;
                        }}
                        interval={0}
                        angle={-20}
                        textAnchor="end"
                        height={50}
                      />
                      <YAxis allowDecimals={false} tick={{ fontSize: chart.tickSize, fill: chart.tick }} />
                      <Tooltip
                        contentStyle={{ background: chart.tooltipBg, color: chart.tooltipInk, border: "1px solid var(--rule)" }}
                        formatter={(value) => {
                          const count = Number(value) || 0;
                          return [reportCopy.tooltipValue(count, percentFor(count, reportStats.classifiedActiveTopicCount)), reportCopy.tooltipName];
                        }}
                      />
                      <Bar dataKey="count" radius={[2, 2, 0, 0]}>
                        {reportStats.chapterData.map((d, i) => (
                          <Cell key={i} fill={d.fill} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <ReportRankingList
                  rows={showAllTopicTypes ? reportStats.chapterRanking : reportStats.chapterData}
                  total={reportStats.classifiedActiveTopicCount}
                  scrollable={showAllTopicTypes}
                />
                {reportStats.chapterRanking.length > REPORT_TOP_LIMIT && (
                  <div className="msc-report-actions">
                    <button
                      type="button"
                      className="msc-btn msc-btn-ghost msc-btn-sm"
                      onClick={() => setShowAllTopicTypes((visible) => !visible)}
                    >
                      {showAllTopicTypes ? reportCopy.collapseAll : reportCopy.showAllTypes(reportStats.chapterRanking.length)}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p className="msc-empty">{notebooksCopy.report.noClassification}</p>
            )}
            {reportStats.unclassifiedTopicCount > 0 && (
              <div className="msc-report-unclassified">
                {reportCopy.unclassified(reportStats.unclassifiedTopicCount, percentFor(reportStats.unclassifiedTopicCount, reportStats.activeList.length))}
              </div>
            )}

            <p className="msc-meta" style={{ marginTop: 18, marginBottom: 6 }}>{notebooksCopy.report.reasonDistribution(reportStats.classifiedActiveReasonCount)}</p>
            <div style={{ width: "100%", height: 210 }}>
              <ResponsiveContainer>
                <BarChart data={reportStats.categoryData} margin={{ top: 4, right: 8, left: -20, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={chart.grid} />
                  <XAxis dataKey="name" tick={{ fontSize: chart.tickSize, fill: chart.tick }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: chart.tickSize, fill: chart.tick }} />
                  <Tooltip
                    contentStyle={{ background: chart.tooltipBg, color: chart.tooltipInk, border: "1px solid var(--rule)" }}
                    formatter={(value) => {
                      const count = Number(value) || 0;
                      return [reportCopy.tooltipValue(count, percentFor(count, reportStats.classifiedActiveReasonCount)), reportCopy.tooltipName];
                    }}
                  />
                  <Bar dataKey="count" radius={[2, 2, 0, 0]}>
                    {reportStats.categoryData.map((d, i) => (
                      <Cell key={i} fill={d.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <ReportRankingList rows={reportStats.categoryData} total={reportStats.classifiedActiveReasonCount} />
            {reportStats.reasonDetailRanking.length > 0 && (
              <>
                <p className="msc-meta" style={{ marginTop: 14, marginBottom: 6 }}>{reportCopy.otherBreakdown}</p>
                <ReportRankingList
                  rows={showAllReasonDetails ? reportStats.reasonDetailRanking : reportStats.reasonDetailData}
                  total={reportStats.activeList.length}
                  scrollable={showAllReasonDetails}
                />
                {reportStats.reasonDetailRanking.length > REPORT_TOP_LIMIT && (
                  <div className="msc-report-actions">
                    <button
                      type="button"
                      className="msc-btn msc-btn-ghost msc-btn-sm"
                      onClick={() => setShowAllReasonDetails((visible) => !visible)}
                    >
                      {showAllReasonDetails ? reportCopy.collapseAll : reportCopy.showAllTypes(reportStats.reasonDetailRanking.length)}
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <p className="msc-empty">{notebooksCopy.report.empty}</p>
        )}

        {reportStats.struggling.length > 0 && (
          <>
            <p className="msc-meta" style={{ marginTop: 18, marginBottom: 6 }}>{reportCopy.struggling}</p>
            {reportStats.struggling.map((e) => (
              <div key={e.id} className="msc-entry" style={{ marginBottom: 6 }}>
                <span className="msc-tag msc-tag-chapter">{topicLabelFor(e)}</span>
                <span className="msc-tag">{reasonLabelFor(e)}</span>
                {/* 题目正文走 MathText，CSS 负责单行省略，避免切断公式。 */}
                <span className="msc-report-entry-problem"><MathText text={e.problem} /></span>
                <div className="msc-meta">{reportCopy.reviewedNotMastered(Number(e.reviewCount) || 0)}</div>
              </div>
            ))}
          </>
        )}

      </details>

      <MaxLearningInsights
        entitlement={entitlement}
        entries={entries}
        history={historySessions}
        cards={flashcards}
        practice={[]}
        accessToken={accessToken}
        getSession={refreshSession}
        onAuthFailure={clearSession}
        onUsageSettled={refreshEntitlement}
      />

      <div style={{ marginTop: 20 }}>
        <button className="msc-btn msc-btn-ghost msc-btn-sm" onClick={resetAll}>
          {notebooksCopy.report.clear}
        </button>
      </div>
    </div>
  );
}
