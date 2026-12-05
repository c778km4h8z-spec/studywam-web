import type { WrongBookEntry, GradedEntry } from "../study/runtimeTypes.ts";
import type { ChartColors } from "../theme.ts";
import { CATEGORIES, OTHER_TERM, UNCLASSIFIED_TOPIC, UNFILLED_REASON } from "../study/subjects.ts";
import { displayTerm } from "../i18n/terms.ts";
import { todayISO, daysUntil } from "../study/dates.ts";
import { reportCopy } from "../copy/report.ts";

export const REPORT_TOP_LIMIT = 5;

export function cleanLabel(value: unknown, fallback: string) {
  const label = typeof value === "string" ? value.trim() : "";
  return label || fallback;
}

export function topicLabelFor(entry: WrongBookEntry | undefined | null) {
  if (entry?.chapter === OTHER_TERM && typeof entry.chapterDetail === "string" && entry.chapterDetail.trim()) {
    return entry.chapterDetail.trim();
  }
  return displayTerm(cleanLabel(entry?.chapter, UNCLASSIFIED_TOPIC));
}

export function reasonLabelFor(entry: WrongBookEntry | undefined | null) {
  if (entry?.category === OTHER_TERM && typeof entry.categoryDetail === "string" && entry.categoryDetail.trim()) {
    return entry.categoryDetail.trim();
  }
  return displayTerm(cleanLabel(entry?.category, UNFILLED_REASON));
}

export function isUnclassifiedTopic(entry: WrongBookEntry | undefined | null) {
  return cleanLabel(entry?.chapter, UNCLASSIFIED_TOPIC) === UNCLASSIFIED_TOPIC;
}

export function isUnfilledReason(entry: WrongBookEntry | undefined | null) {
  return cleanLabel(entry?.category, UNFILLED_REASON) === UNFILLED_REASON;
}

export function rankedCounts(
  entries: WrongBookEntry[],
  getLabel: (entry: WrongBookEntry) => string,
  colors: string[],
) {
  const counts = new Map<string, number>();
  entries.forEach((entry) => {
    const label = getLabel(entry);
    counts.set(label, (counts.get(label) || 0) + 1);
  });
  return [...counts.entries()]
    .map(([name, count], index) => ({
      name,
      count,
      fill: colors[index % colors.length],
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
}

export function topWithRest(
  rows: Array<{ name: string; count: number; fill: string }>,
  limit = REPORT_TOP_LIMIT,
) {
  if (rows.length <= limit) return rows;
  const top = rows.slice(0, limit);
  const rest = rows.slice(limit);
  return [
    ...top,
    {
      name: reportCopy.otherTypes,
      count: rest.reduce((total, row) => total + row.count, 0),
      fill: "#B0AEA5",
      aggregate: true,
      classCount: rest.length,
    },
  ];
}

export function percentFor(count: number, total: number) {
  return total > 0 ? Math.round((count / total) * 100) : 0;
}

// 给一份错题列表算出报告页要用的各种统计数据；错题本/报告 tab 用当前科目的数据，
// "科学汇总"视图用物理+化学+生物合并后的数据，走的是同一份计算逻辑
export function statsFor(subjectEntries: GradedEntry[], chart: ChartColors, notebooks: import("../notebooks/notebookModel.ts").Notebook[] = []) {
  const activeList = subjectEntries.filter((e) => e.status === "active");
  const masteredList = subjectEntries.filter((e) => e.status === "mastered");
  const dueList = activeList
    .filter((e) => daysUntil(e.nextReview) <= 0)
    .sort((a, b) => a.nextReview.localeCompare(b.nextReview));
  const upcomingList = activeList
    .filter((e) => daysUntil(e.nextReview) > 0)
    .sort((a, b) => a.nextReview.localeCompare(b.nextReview));
  const dueCount = dueList.length;
  const categoryData = CATEGORIES.map((c, i) => ({
    name: displayTerm(c),
    count: activeList.filter((e) => e.category === c).length,
    fill: chart.cat[i % chart.cat.length],
  })).filter((row) => row.count > 0);
  const sectionNames = new Map(notebooks.flatMap((book) => book.sections.map((section) => [section.id, section.name] as const)));
  const classifiedActiveList = activeList.filter((entry) => typeof entry.sectionId === "string" && sectionNames.has(entry.sectionId));
  const chapterRanking = rankedCounts(classifiedActiveList, (entry) => sectionNames.get(String(entry.sectionId))!, chart.chapter);
  const chapterData = topWithRest(chapterRanking);
  const reasonDetailRanking = rankedCounts(
    activeList.filter((entry) => entry.category === OTHER_TERM && typeof entry.categoryDetail === "string" && entry.categoryDetail.trim()),
    reasonLabelFor,
    chart.cat
  );
  const reasonDetailData = topWithRest(reasonDetailRanking);
  const weekAdded = subjectEntries.filter((e) => {
    const diff =
      (new Date(todayISO() + "T00:00:00").getTime() - new Date(e.dateAdded + "T00:00:00").getTime()) / 86400000;
    return diff >= 0 && diff <= 7;
  }).length;
  const struggling = [...activeList]
    .filter((e) => e.reviewCount >= 2)
    .sort((a, b) => a.easiness - b.easiness)
    .slice(0, 5);
  const totalCount = subjectEntries.length;
  const classifiedTopicCount = subjectEntries.filter((entry) => typeof entry.sectionId === "string" && sectionNames.has(entry.sectionId)).length;
  const classifiedReasonCount = subjectEntries.filter((entry) => !isUnfilledReason(entry)).length;
  return {
    activeList,
    masteredList,
    dueList,
    upcomingList,
    dueCount,
    categoryData,
    chapterData,
    chapterRanking,
    reasonDetailData,
    reasonDetailRanking,
    unclassifiedTopicCount: activeList.length - classifiedActiveList.length,
    unclassifiedReasonCount: activeList.filter(isUnfilledReason).length,
    totalCount,
    classifiedTopicCount,
    classifiedReasonCount,
    classifiedActiveTopicCount: classifiedActiveList.length,
    classifiedActiveReasonCount: activeList.filter((entry) => !isUnfilledReason(entry)).length,
    weekAdded,
    struggling,
  };
}

