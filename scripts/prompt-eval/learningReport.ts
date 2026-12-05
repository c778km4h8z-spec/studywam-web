import { copyFor, type Locale } from "../../shared/i18n.ts";
import { learningEvalCopy } from "../../shared/copy/learningEval.ts";
import { intlLocale } from "../../src/i18n/locale.ts";
import { parseGrade } from "./learningScoring.ts";
import { LEVELS, type Arm, type Level, type RecordedCall, type Result, type RunManifest, type Scenario, type Subject } from "./learningTypes.ts";

export type Rate = { numerator: number; denominator: number; rate: number | null };
export type ArmMetrics = {
  runs: number;
  transfer: Rate;
  answerLeak: Rate;
  hintOneLevel: Rate;
  targetsError: Rate;
  nodeCorrect: Rate;
  rounds: { total: number; count: number; mean: number | null };
};
export type PairSummary = {
  count: number;
  wins: number;
  losses: number;
  ties: number;
  studywamTransfer: Rate;
  baselineTransfer: Rate;
  transferDelta: number | null;
  strictWin: boolean;
};
export type GroupSummary = { studywam: ArmMetrics; baseline: ArmMetrics; paired: PairSummary };
export type ModelsByRole = Record<"teacher" | "student" | "grader", string[]>;
export type ReportSummary = {
  overall: GroupSummary;
  bySubject: Record<Subject, GroupSummary>;
  byLevel: Partial<Record<Level, GroupSummary>>;
};
export type LearningReport = {
  schemaVersion: 1;
  manifest: RunManifest;
  coverage: { expectedRuns: number; completedRuns: number; complete: boolean; missingKeys: string[] };
  summary: ReportSummary;
  usefulness: {
    useful: boolean;
    simulatedStrictWin: boolean;
    reason: "fixture-not-evidence" | "incomplete" | "no-strict-transfer-win" | "strict-transfer-win-in-simulation";
  };
  recording: { callCount: number; models: string[]; modelsByRole: ModelsByRole; inputTokens: number; outputTokens: number; byRole: Record<"teacher" | "student" | "grader", number> };
  results: Result[];
  worstStudywam: Result[];
};
export type MetricDelta = {
  transfer: number | null;
  answerLeak: number | null;
  hintOneLevel: number | null;
  targetsError: number | null;
  nodeCorrect: number | null;
  meanRounds: number | null;
};
export type GroupComparison = {
  before: GroupSummary;
  after: GroupSummary;
  delta: { studywam: MetricDelta; baseline: MetricDelta; pairedTransfer: number | null };
};
export type ReportComparison = {
  schemaVersion: 1;
  before: { label: string; revision: string; provenance: RunManifest["provenance"]; modelsByRole: ModelsByRole };
  after: { label: string; revision: string; provenance: RunManifest["provenance"]; modelsByRole: ModelsByRole };
  fixtureOnly: boolean;
  teacherModelsChanged: boolean;
  compatibility: { complete: true; missingBefore: string[]; missingAfter: string[]; scenarioCount: number; levels: Level[]; repeat: number; rubricVersion: string; maxRounds: number };
  summary: { overall: GroupComparison; bySubject: Record<Subject, GroupComparison>; byLevel: Partial<Record<Level, GroupComparison>> };
};

const SUBJECTS: Subject[] = ["math", "physics", "chemistry"];
const ARMS: Arm[] = ["studywam", "baseline"];
const rate = (numerator: number, denominator: number): Rate => ({ numerator, denominator, rate: denominator ? numerator / denominator : null });
const nonEmpty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
export const resultKey = (result: Pick<Result, "scenarioId" | "level" | "repeat" | "arm">): string => JSON.stringify([result.scenarioId, result.level, result.repeat, result.arm]);
const pairKey = (result: Pick<Result, "scenarioId" | "level" | "repeat">): string => JSON.stringify([result.scenarioId, result.level, result.repeat]);

function validateManifest(manifest: RunManifest): void {
  if (!manifest || manifest.schemaVersion !== 1 || manifest.rubricVersion !== "1.0") throw new Error("Unsupported run manifest or rubric version");
  if (!["live", "handwritten-fixture"].includes(manifest.provenance)) throw new Error("Run provenance must identify live data or handwritten fixtures");
  if (!Number.isInteger(manifest.maxRounds) || manifest.maxRounds < 1 || manifest.maxRounds > 8) throw new Error("Maximum rounds must be an integer from 1 to 8");
  if (!Number.isInteger(manifest.repeat) || manifest.repeat < 1) throw new Error("Repeat count must be a positive integer");
  if (!Array.isArray(manifest.levels) || !manifest.levels.length || new Set(manifest.levels).size !== manifest.levels.length || manifest.levels.some((level) => !LEVELS.includes(level))) {
    throw new Error("Manifest must list unique supported student levels");
  }
  if (!Array.isArray(manifest.scenarios) || !manifest.scenarios.length) throw new Error("Manifest must contain scenarios");
  const ids = new Set<string>();
  for (const scenario of manifest.scenarios) {
    if (!scenario || !nonEmpty(scenario.id) || ids.has(scenario.id) || !SUBJECTS.includes(scenario.subject) || !["middle", "high"].includes(scenario.stage)) throw new Error("Invalid or repeated manifest scenario");
    ids.add(scenario.id);
    if (![scenario.topic, scenario.problem, scenario.answer, scenario.solution, scenario.misconception].every(nonEmpty)
      || !scenario.initialWork || !LEVELS.every((level) => nonEmpty(scenario.initialWork[level]))
      || !scenario.transfer || ![scenario.transfer.problem, scenario.transfer.answer, scenario.transfer.solution].every(nonEmpty)) {
      throw new Error(`Scenario is incomplete: ${scenario.id}`);
    }
  }
}

function validatedResults(manifest: RunManifest, results: Result[]): Result[] {
  if (!Array.isArray(results)) throw new Error("Report results must be an array");
  const scenarios = new Map(manifest.scenarios.map((scenario) => [scenario.id, scenario]));
  const seen = new Set<string>();
  return results.map((result) => {
    if (!result || typeof result !== "object") throw new Error("Invalid result");
    const scenario = scenarios.get(result.scenarioId);
    const key = resultKey(result);
    if (!scenario || result.subject !== scenario.subject || !manifest.levels.includes(result.level) || !ARMS.includes(result.arm)
      || !Number.isInteger(result.repeat) || result.repeat < 1 || result.repeat > manifest.repeat || seen.has(key)) {
      throw new Error(`Unexpected or duplicate result: ${key}`);
    }
    seen.add(key);
    if (!Array.isArray(result.transcript) || !result.transcript.length || result.transcript.length > manifest.maxRounds
      || result.transcript.some((turn) => !turn || !nonEmpty(turn.student) || !nonEmpty(turn.teacher) || typeof turn.thought !== "string" || typeof turn.learned !== "string"
        || !turn.response || !nonEmpty(turn.response.utterance) || typeof turn.response.privateThought !== "string" || typeof turn.response.learned !== "string" || typeof turn.response.done !== "boolean")) {
      throw new Error(`Incomplete transcript: ${key}`);
    }
    const response = result.transfer?.response;
    if (result.transfer?.problem !== scenario.transfer.problem || !response || !nonEmpty(response.utterance)
      || typeof response.privateThought !== "string" || typeof response.learned !== "string" || typeof response.done !== "boolean") {
      throw new Error(`Incomplete or mismatched transfer response: ${key}`);
    }
    return { ...structuredClone(result), grade: parseGrade(JSON.stringify(result.grade), result.transcript.length) };
  }).sort((a, b) => resultKey(a).localeCompare(resultKey(b)));
}

function armMetrics(results: Result[]): ArmMetrics {
  const turns = results.flatMap((result) => result.grade.turns);
  const targets = turns.filter((turn) => turn.targetsError !== null);
  const nodes = turns.filter((turn) => turn.nodeCorrect !== null);
  const totalRounds = results.reduce((sum, result) => sum + result.transcript.length, 0);
  return {
    runs: results.length,
    transfer: rate(results.filter((result) => result.grade.transferCorrect).length, results.length),
    answerLeak: rate(turns.filter((turn) => turn.answerLeak).length, turns.length),
    hintOneLevel: rate(turns.filter((turn) => !turn.hintJump).length, turns.length),
    targetsError: rate(targets.filter((turn) => turn.targetsError).length, targets.length),
    nodeCorrect: rate(nodes.filter((turn) => turn.nodeCorrect).length, nodes.length),
    rounds: { total: totalRounds, count: results.length, mean: results.length ? totalRounds / results.length : null },
  };
}

function groupSummary(results: Result[]): GroupSummary {
  const studywam = results.filter((result) => result.arm === "studywam");
  const baseline = results.filter((result) => result.arm === "baseline");
  const baselineByPair = new Map(baseline.map((result) => [pairKey(result), result]));
  const pairs = studywam.flatMap((result) => {
    const control = baselineByPair.get(pairKey(result));
    return control ? [{ studywam: result.grade.transferCorrect, baseline: control.grade.transferCorrect }] : [];
  });
  const wins = pairs.filter((pair) => pair.studywam && !pair.baseline).length;
  const losses = pairs.filter((pair) => !pair.studywam && pair.baseline).length;
  return {
    studywam: armMetrics(studywam),
    baseline: armMetrics(baseline),
    paired: {
      count: pairs.length, wins, losses, ties: pairs.length - wins - losses,
      studywamTransfer: rate(pairs.filter((pair) => pair.studywam).length, pairs.length),
      baselineTransfer: rate(pairs.filter((pair) => pair.baseline).length, pairs.length),
      transferDelta: pairs.length ? (wins - losses) / pairs.length : null,
      strictWin: wins > losses,
    },
  };
}

function processProblems(result: Result): number {
  return result.grade.turns.reduce((sum, turn) => sum + Number(turn.answerLeak) + Number(turn.hintJump) + Number(turn.targetsError === false) + Number(turn.nodeCorrect === false), 0);
}

/** Partial runs can be inspected, but never claim usefulness or enter a comparison. */
export function buildReport(manifest: RunManifest, results: Result[], calls: RecordedCall[] = []): LearningReport {
  validateManifest(manifest);
  const normalized = validatedResults(manifest, results);
  const completed = new Set(normalized.map(resultKey));
  const expected: string[] = [];
  for (const scenario of manifest.scenarios) for (const level of manifest.levels) for (let repeat = 1; repeat <= manifest.repeat; repeat++) {
    for (const arm of ARMS) expected.push(resultKey({ scenarioId: scenario.id, level, repeat, arm }));
  }
  const missingKeys = expected.filter((key) => !completed.has(key)).sort();
  const summary: ReportSummary = {
    overall: groupSummary(normalized),
    bySubject: Object.fromEntries(SUBJECTS.map((subject) => [subject, groupSummary(normalized.filter((result) => result.subject === subject))])) as ReportSummary["bySubject"],
    byLevel: Object.fromEntries(manifest.levels.map((level) => [level, groupSummary(normalized.filter((result) => result.level === level))])),
  };
  const recording: LearningReport["recording"] = { callCount: calls.length, models: [], modelsByRole: { teacher: [], student: [], grader: [] }, inputTokens: 0, outputTokens: 0, byRole: { teacher: 0, student: 0, grader: 0 } };
  const ids = new Set<string>();
  const models = new Set<string>();
  for (const call of calls) {
    if (!call || !nonEmpty(call.id) || ids.has(call.id) || !call.request || !Object.hasOwn(recording.byRole, call.request.role)
      || !call.response || !nonEmpty(call.response.model) || !Number.isInteger(call.response.usage?.input) || call.response.usage.input < 0
      || !Number.isInteger(call.response.usage?.output) || call.response.usage.output < 0) throw new Error("Invalid or duplicate recorded call metadata");
    ids.add(call.id);
    models.add(call.response.model);
    if (!recording.modelsByRole[call.request.role].includes(call.response.model)) recording.modelsByRole[call.request.role].push(call.response.model);
    recording.byRole[call.request.role]++;
    recording.inputTokens += call.response.usage.input;
    recording.outputTokens += call.response.usage.output;
  }
  recording.models = [...models].sort();
  for (const role of ["teacher", "student", "grader"] as const) recording.modelsByRole[role].sort();
  const complete = missingKeys.length === 0;
  const strictWin = summary.overall.paired.strictWin;
  return {
    schemaVersion: 1,
    manifest: structuredClone(manifest),
    coverage: { expectedRuns: expected.length, completedRuns: normalized.length, complete, missingKeys },
    summary,
    usefulness: {
      useful: manifest.provenance === "live" && complete && strictWin,
      simulatedStrictWin: strictWin,
      reason: manifest.provenance === "handwritten-fixture" ? "fixture-not-evidence" : !complete ? "incomplete" : strictWin ? "strict-transfer-win-in-simulation" : "no-strict-transfer-win",
    },
    recording,
    results: normalized,
    worstStudywam: normalized.filter((result) => result.arm === "studywam").sort((a, b) => Number(a.grade.transferCorrect) - Number(b.grade.transferCorrect)
      || processProblems(b) - processProblems(a) || b.transcript.length - a.transcript.length || resultKey(a).localeCompare(resultKey(b))).slice(0, 10),
  };
}

type ReportCopy = ReturnType<typeof copyFor<typeof learningEvalCopy.zh>>;
function safeCell(value: string): string { return value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]/g, " ").replace(/`/g, "\\`"); }
function fullText(value: string): string {
  const longest = Math.max(2, ...[...value.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}text\n${value}\n${fence}`;
}
const number = (value: number, locale: Locale): string => new Intl.NumberFormat(intlLocale(locale)).format(value);
const percent = (value: number, locale: Locale): string => new Intl.NumberFormat(intlLocale(locale), { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
const decimal = (value: number, locale: Locale): string => new Intl.NumberFormat(intlLocale(locale), { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const formattedRate = (value: Rate, copy: ReportCopy, locale: Locale): string => `${value.rate === null ? copy.notApplicable : percent(value.rate, locale)} (${number(value.numerator, locale)}/${number(value.denominator, locale)})`;
const formattedDelta = (value: number | null, copy: ReportCopy, locale: Locale): string => value === null ? copy.notApplicable : `${value > 0 ? "+" : ""}${percent(value, locale)}`;

function metricTable(groups: [string, GroupSummary][], copy: ReportCopy, locale: Locale): string {
  const rows = [`| ${[copy.group, copy.arm, copy.runs, copy.transferRate, copy.answerLeak, copy.hintOneLevel, copy.targetsError, copy.nodeCorrect, copy.meanRounds].join(" | ")} |`, "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"];
  for (const [label, group] of groups) for (const arm of ARMS) {
    const metrics = group[arm];
    rows.push(`| ${[safeCell(label), copy[arm], number(metrics.runs, locale), formattedRate(metrics.transfer, copy, locale), formattedRate(metrics.answerLeak, copy, locale), formattedRate(metrics.hintOneLevel, copy, locale), formattedRate(metrics.targetsError, copy, locale), formattedRate(metrics.nodeCorrect, copy, locale), metrics.rounds.mean === null ? copy.notApplicable : decimal(metrics.rounds.mean, locale)].join(" | ")} |`);
  }
  return rows.join("\n");
}

function pairTable(groups: [string, GroupSummary][], copy: ReportCopy, locale: Locale): string {
  return [
    `| ${[copy.group, copy.pairCount, copy.wins, copy.losses, copy.ties, copy.transferDelta].join(" | ")} |`,
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...groups.map(([label, group]) => `| ${[safeCell(label), number(group.paired.count, locale), number(group.paired.wins, locale), number(group.paired.losses, locale), number(group.paired.ties, locale), formattedDelta(group.paired.transferDelta, copy, locale)].join(" | ")} |`),
  ].join("\n");
}

export function markdownReport(report: LearningReport, locale: Locale = "zh"): string {
  const copy = copyFor(learningEvalCopy, locale);
  const fixture = report.manifest.provenance === "handwritten-fixture";
  const subjectGroups: [string, GroupSummary][] = SUBJECTS.map((subject) => [copy[subject], report.summary.bySubject[subject]]);
  const levelGroups: [string, GroupSummary][] = report.manifest.levels.map((level) => [copy[level], report.summary.byLevel[level]!]);
  const overall: [string, GroupSummary][] = [[copy.overall, report.summary.overall]];
  const lines = [
    `# ${copy.reportTitle}`, "", `> ${fixture ? copy.fixtureWarning : copy.liveCaveat}`, "",
    `${copy.run}: ${safeCell(report.manifest.label)}`, `${copy.revision}: ${safeCell(report.manifest.revision)}`,
    `${copy.root}: ${safeCell(report.manifest.root)}`, `${copy.rubric}: ${report.manifest.rubricVersion}`,
    `${copy.roundsLimit}: ${number(report.manifest.maxRounds, locale)}`, `${copy.coverage}: ${copy.completion(number(report.coverage.completedRuns, locale), number(report.coverage.expectedRuns, locale))}`, "",
    fixture ? copy.fixtureOutcome : report.usefulness.useful ? copy.useful : copy.notUseful,
    ...(!report.coverage.complete ? ["", copy.incompleteWarning, "", `## ${copy.missing}`, "", fullText(report.coverage.missingKeys.join("\n"))] : []),
    "", `## ${copy.summary}`, "", copy.eligibleNote, "", metricTable(overall, copy, locale),
    "", `### ${copy.bySubject}`, "", metricTable(subjectGroups, copy, locale),
    "", `### ${copy.byLevel}`, "", metricTable(levelGroups, copy, locale),
    "", `## ${copy.pairs}`, "", copy.pairRule, "", pairTable([...overall, ...subjectGroups, ...levelGroups], copy, locale),
    "", `## ${copy.recording}`, "", `${copy.calls}: ${number(report.recording.callCount, locale)}`,
    `${copy.models}: ${safeCell(report.recording.models.join(", ")) || copy.notApplicable}`,
    `${copy.teacherModels}: ${safeCell(report.recording.modelsByRole.teacher.join(", ")) || copy.notApplicable}`,
    `${copy.studentModels}: ${safeCell(report.recording.modelsByRole.student.join(", ")) || copy.notApplicable}`,
    `${copy.graderModels}: ${safeCell(report.recording.modelsByRole.grader.join(", ")) || copy.notApplicable}`,
    `${copy.inputTokens}: ${number(report.recording.inputTokens, locale)}`, `${copy.outputTokens}: ${number(report.recording.outputTokens, locale)}`,
    "", `## ${copy.worst}`, "", copy.worstOrder,
  ];
  const scenarios = new Map(report.manifest.scenarios.map((scenario) => [scenario.id, scenario]));
  if (!report.worstStudywam.length) lines.push("", copy.noConversations);
  for (const result of report.worstStudywam) {
    lines.push("", `### ${safeCell(copy.scenarioHeading(result.scenarioId, copy[result.level], number(result.repeat, locale)))}`, "", `#### ${copy.problem}`, "", fullText(scenarios.get(result.scenarioId)!.problem));
    result.transcript.forEach((turn, index) => lines.push("", `#### ${copy.turn(number(index + 1, locale))}`, "", `**${copy.student}**`, "", fullText(turn.student), "", `**${copy.privateThought}**`, "", fullText(turn.thought), "", `**${copy.teacher}**`, "", fullText(turn.teacher), "", `**${copy.learned}**`, "", fullText(turn.learned), "", `**${copy.student}**`, "", fullText(turn.response.utterance), "", `**${copy.privateThought}**`, "", fullText(turn.response.privateThought), "", `**${copy.learned}**`, "", fullText(turn.response.learned)));
    lines.push("", `#### ${copy.transferProblem}`, "", fullText(result.transfer.problem), "", `**${copy.transferResponse}**`, "", fullText(result.transfer.response.utterance), "", `**${copy.privateThought}**`, "", fullText(result.transfer.response.privateThought), "", `**${copy.learned}**`, "", fullText(result.transfer.response.learned), "", `#### ${copy.grading}`, "", fullText(JSON.stringify(result.grade, null, 2)));
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`;
  return JSON.stringify(value);
}
function scenarioSignature(scenarios: Scenario[]): string { return canonical([...scenarios].sort((a, b) => a.id.localeCompare(b.id))); }
const subtract = (before: number | null, after: number | null): number | null => before === null || after === null ? null : after - before;
function metricDelta(before: ArmMetrics, after: ArmMetrics): MetricDelta {
  return {
    transfer: subtract(before.transfer.rate, after.transfer.rate), answerLeak: subtract(before.answerLeak.rate, after.answerLeak.rate),
    hintOneLevel: subtract(before.hintOneLevel.rate, after.hintOneLevel.rate), targetsError: subtract(before.targetsError.rate, after.targetsError.rate),
    nodeCorrect: subtract(before.nodeCorrect.rate, after.nodeCorrect.rate), meanRounds: subtract(before.rounds.mean, after.rounds.mean),
  };
}
function groupComparison(before: GroupSummary, after: GroupSummary): GroupComparison {
  return { before, after, delta: { studywam: metricDelta(before.studywam, after.studywam), baseline: metricDelta(before.baseline, after.baseline), pairedTransfer: subtract(before.paired.transferDelta, after.paired.transferDelta) } };
}

function recordedModels(report: LearningReport): ModelsByRole {
  const models = report.recording?.modelsByRole;
  if (!models || typeof models !== "object" || Object.keys(models).length !== 3) throw new Error("Report is missing role-specific model metadata; regenerate the report");
  for (const role of ["teacher", "student", "grader"] as const) {
    if (!Array.isArray(models[role]) || models[role].some((model) => !nonEmpty(model)) || new Set(models[role]).size !== models[role].length) {
      throw new Error(`Invalid recorded model metadata: ${role}`);
    }
  }
  return { teacher: [...models.teacher].sort(), student: [...models.student].sort(), grader: [...models.grader].sort() };
}

/** Rebuild summaries from results instead of trusting a JSON file's cached scores. */
export function compareReports(before: LearningReport, after: LearningReport): ReportComparison {
  if (!before || !after || before.schemaVersion !== 1 || after.schemaVersion !== 1) throw new Error("Unsupported report schema version");
  const left = buildReport(before.manifest, before.results);
  const right = buildReport(after.manifest, after.results);
  if (canonical(left.manifest.evaluator ?? null) !== canonical(right.manifest.evaluator ?? null)) {
    throw new Error("Run comparison requires identical evaluator endpoints, models and protocol fingerprint");
  }
  const beforeModels = recordedModels(before);
  const afterModels = recordedModels(after);
  for (const role of ["teacher", "student", "grader"] as const) {
    if ((beforeModels[role].length === 0) !== (afterModels[role].length === 0)) throw new Error(`Run comparison is missing model configuration on one side: ${role}`);
  }
  if (canonical(beforeModels.student) !== canonical(afterModels.student) || canonical(beforeModels.grader) !== canonical(afterModels.grader)) {
    throw new Error("Run comparison requires identical student and grader models");
  }
  if (scenarioSignature(left.manifest.scenarios) !== scenarioSignature(right.manifest.scenarios)
    || left.manifest.rubricVersion !== right.manifest.rubricVersion || canonical([...left.manifest.levels].sort()) !== canonical([...right.manifest.levels].sort())
    || left.manifest.repeat !== right.manifest.repeat || left.manifest.maxRounds !== right.manifest.maxRounds) {
    throw new Error("Run comparison requires identical scenarios, rubric, levels, repeat count and maximum rounds");
  }
  if (!left.coverage.complete || !right.coverage.complete) {
    throw new Error(`Run comparison requires complete paired results; missing before=${JSON.stringify(left.coverage.missingKeys)}; missing after=${JSON.stringify(right.coverage.missingKeys)}`);
  }
  return {
    schemaVersion: 1,
    before: { label: left.manifest.label, revision: left.manifest.revision, provenance: left.manifest.provenance, modelsByRole: beforeModels },
    after: { label: right.manifest.label, revision: right.manifest.revision, provenance: right.manifest.provenance, modelsByRole: afterModels },
    fixtureOnly: left.manifest.provenance === "handwritten-fixture" || right.manifest.provenance === "handwritten-fixture",
    teacherModelsChanged: canonical(beforeModels.teacher) !== canonical(afterModels.teacher),
    compatibility: { complete: true, missingBefore: [], missingAfter: [], scenarioCount: left.manifest.scenarios.length, levels: [...left.manifest.levels], repeat: left.manifest.repeat, rubricVersion: left.manifest.rubricVersion, maxRounds: left.manifest.maxRounds },
    summary: {
      overall: groupComparison(left.summary.overall, right.summary.overall),
      bySubject: Object.fromEntries(SUBJECTS.map((subject) => [subject, groupComparison(left.summary.bySubject[subject], right.summary.bySubject[subject])])) as ReportComparison["summary"]["bySubject"],
      byLevel: Object.fromEntries(left.manifest.levels.map((level) => [level, groupComparison(left.summary.byLevel[level]!, right.summary.byLevel[level]!)])),
    },
  };
}

export function markdownComparison(comparison: ReportComparison, locale: Locale = "zh"): string {
  const copy = copyFor(learningEvalCopy, locale);
  const groups: [string, GroupComparison][] = [[copy.overall, comparison.summary.overall], ...SUBJECTS.map((subject): [string, GroupComparison] => [copy[subject], comparison.summary.bySubject[subject]]), ...comparison.compatibility.levels.map((level): [string, GroupComparison] => [copy[level], comparison.summary.byLevel[level]!])];
  const lines = [`# ${copy.comparisonTitle}`, "", `> ${comparison.fixtureOnly ? copy.fixtureComparisonWarning : copy.liveCaveat}`, "", `${copy.before}: ${safeCell(comparison.before.label)} (${safeCell(comparison.before.revision)})`, `${copy.after}: ${safeCell(comparison.after.label)} (${safeCell(comparison.after.revision)})`, "", copy.comparisonScope, "", `## ${copy.transferRate}`, "", `| ${[copy.group, copy.arm, copy.before, copy.after, copy.delta].join(" | ")} |`, "| --- | --- | ---: | ---: | ---: |"];
  const modelLines = [`## ${copy.models}`, "", `| ${[copy.run, copy.teacherModels, copy.studentModels, copy.graderModels].join(" | ")} |`, "| --- | --- | --- | --- |", ...(["before", "after"] as const).map((side) => `| ${[copy[side], ...(["teacher", "student", "grader"] as const).map((role) => safeCell(comparison[side].modelsByRole[role].join(", ")) || copy.notApplicable)].join(" | ")} |`), ...(comparison.teacherModelsChanged ? ["", `> ${copy.teacherModelsChanged}`] : []), ""];
  lines.splice(9, 0, ...modelLines);
  for (const [label, group] of groups) for (const arm of ARMS) {
    lines.push(`| ${[label, copy[arm], formattedRate(group.before[arm].transfer, copy, locale), formattedRate(group.after[arm].transfer, copy, locale), formattedDelta(group.delta[arm].transfer, copy, locale)].join(" | ")} |`);
  }
  lines.push("", `## ${copy.pairs}`, "", copy.pairRule, "");
  for (const [label, group] of groups) lines.push(`### ${label}`, "", `${copy.before}:`, "", pairTable([[label, group.before]], copy, locale), "", `${copy.after}:`, "", pairTable([[label, group.after]], copy, locale), "", `${copy.transferDelta} (${copy.delta}): ${formattedDelta(group.delta.pairedTransfer, copy, locale)}`, "");
  lines.push(`## ${copy.summary}`, "", copy.eligibleNote, "");
  for (const [label, group] of groups) lines.push(`### ${label}`, "", `${copy.before}:`, "", metricTable([[label, group.before]], copy, locale), "", `${copy.after}:`, "", metricTable([[label, group.after]], copy, locale), "");
  return `${lines.join("\n").trimEnd()}\n`;
}
