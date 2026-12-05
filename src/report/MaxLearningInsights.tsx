import { useMemo, useState, type ReactNode } from "react";
import { Brain, CalendarRange, ListChecks, Sparkles, type LucideIcon } from "lucide-react";
import { maxInsightEstimatedPercent } from "../../shared/maxLearningInsights.ts";
import { requestMaxLearningInsight } from "../ai/studyApi.ts";
import type { AuthFailureCallback, AuthSessionGetter } from "../auth/sessionRequest.ts";
import { reportCopy } from "../copy/report.ts";

const ACTIONS: Array<{ key: string; label: string; icon: LucideIcon }> = [
  { key: "weak_knowledge", label: reportCopy.insightActions.weak_knowledge, icon: Brain },
  { key: "long_term_report", label: reportCopy.insightActions.long_term_report, icon: CalendarRange },
  { key: "review_plan", label: reportCopy.insightActions.review_plan, icon: ListChecks },
];

// 权益 shape：只取这个组件实际读取的判定位，不耦合 EntitlementProvider 的完整权益类型。
export interface EntitlementLike {
  accessMode?: string;
  effectivePlanKey?: string;
}

// 错题条目只需要能取到排序字段和标题；其余字段原样进 payload。
export interface MaxInsightEntry {
  id: string;
  updatedAt?: string;
  dateAdded?: string;
  title?: string;
  problem?: string;
}

// 分析结果只约束 UI 要渲染的字段；后端返回的其它内容不在这里展开。
interface MaxInsightResult {
  range?: { start?: ReactNode; end?: ReactNode };
  sources?: { wrongBook?: ReactNode; history?: ReactNode; cards?: ReactNode; practice?: ReactNode };
  summary?: ReactNode;
  findings?: ReactNode[];
  recommendations?: ReactNode[];
  trainingGroup?: ReactNode[];
  schedule?: ReactNode[];
}

function shortTitle(entry: MaxInsightEntry | null | undefined): string {
  const value = String(entry?.title || entry?.problem || reportCopy.insightUntitled).trim();
  return value.length > 54 ? `${value.slice(0, 54)}…` : value;
}

interface MaxLearningInsightsProps {
  entitlement?: EntitlementLike;
  entries?: MaxInsightEntry[];
  history?: unknown[];
  cards?: unknown[];
  practice?: unknown[];
  accessToken: string;
  getSession?: AuthSessionGetter;
  onAuthFailure?: AuthFailureCallback;
  onUsageSettled?: () => void;
}

export default function MaxLearningInsights({
  entitlement,
  entries = [],
  history = [],
  cards = [],
  practice = [],
  accessToken,
  getSession,
  onAuthFailure,
  onUsageSettled,
}: MaxLearningInsightsProps) {
  const enabled = entitlement?.accessMode === "site_free"
    || entitlement?.accessMode === "local_unlimited"
    || entitlement?.effectivePlanKey === "max"
    || entitlement?.effectivePlanKey === "lifetime";
  const candidates = useMemo(() => [...entries]
    .sort((a, b) => String(b.updatedAt || b.dateAdded || "").localeCompare(String(a.updatedAt || a.dateAdded || "")))
    .slice(0, 30), [entries]);
  const [batchSize, setBatchSize] = useState(10);
  const [selected, setSelected] = useState(() => new Set<string>());
  const [busy, setBusy] = useState("");
  const [operationIds, setOperationIds] = useState<Record<string, string | null>>({});
  const [error, setError] = useState("");
  const [result, setResult] = useState<MaxInsightResult | null>(null);

  const chooseLatest = (size = batchSize) => setSelected(new Set(candidates.slice(0, size).map((entry) => entry.id)));
  const toggleEntry = (id: string) => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else if (next.size < batchSize) next.add(id);
    return next;
  });

  const run = async (action: string) => {
    if (!enabled || busy) return;
    const selectedEntries = action === "batch_wrong_book"
      ? candidates.filter((entry) => selected.has(entry.id))
      : entries;
    if (action === "batch_wrong_book" && selectedEntries.length !== batchSize) {
      setError(reportCopy.insightExactCount(batchSize));
      return;
    }
    const operationId = operationIds[action] || crypto.randomUUID();
    setOperationIds((current) => ({ ...current, [action]: operationId }));
    setBusy(action);
    setError("");
    try {
      const response = await requestMaxLearningInsight({
        action,
        operationId,
        entries: selectedEntries,
        history,
        cards,
        practice,
      }, accessToken, { getSession, onAuthFailure });
      setResult({ action, ...response.result });
      setOperationIds((current) => ({ ...current, [action]: null }));
      onUsageSettled?.();
    } catch (cause) {
      setError((cause as Error)?.message || reportCopy.insightFailed);
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="max-insights" aria-labelledby="max-insights-title">
      <div className="max-insights-heading">
        <div>
          <h2 id="max-insights-title">{reportCopy.insightTitle}</h2>
        </div>
        <Sparkles size={20} aria-hidden="true" />
      </div>
      {!enabled ? (
        <div className="max-insights-locked">
          <strong>{reportCopy.insightLockedTitle}</strong>
          <span>{reportCopy.insightLockedBody}</span>
        </div>
      ) : (
        <>
          <div className="max-insights-actions">
            {ACTIONS.map(({ key, label, icon: Icon }) => (
              <button key={key} type="button" className="msc-btn msc-btn-ghost" disabled={Boolean(busy)} onClick={() => run(key)}>
                <Icon size={16} aria-hidden="true" />
                {busy === key ? reportCopy.insightRunning : label}
              </button>
            ))}
          </div>

          <div className="max-insights-batch">
            <div className="max-insights-batch-heading">
              <div>
                <h3>{reportCopy.batchTitle}</h3>
                <p>{reportCopy.batchEstimate(maxInsightEstimatedPercent("batch_wrong_book", batchSize))}</p>
              </div>
              <div className="max-insights-size" aria-label={reportCopy.batchSizeLabel}>
                {[10, 20, 30].map((size) => (
                  <button key={size} type="button" aria-pressed={batchSize === size} onClick={() => {
                    setBatchSize(size);
                    setSelected(new Set());
                  }}>{reportCopy.batchSize(size)}</button>
                ))}
              </div>
            </div>
            {candidates.length >= batchSize ? (
              <>
                <div className="max-insights-select-tools">
                  <span>{reportCopy.batchSelected(selected.size, batchSize)}</span>
                  <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={() => chooseLatest()}>{reportCopy.batchLatest(batchSize)}</button>
                </div>
                <div className="max-insights-entry-list">
                  {candidates.map((entry) => (
                    <label key={entry.id}>
                      <input type="checkbox" checked={selected.has(entry.id)} onChange={() => toggleEntry(entry.id)} />
                      <span>{shortTitle(entry)}</span>
                    </label>
                  ))}
                </div>
                <button type="button" className="msc-btn msc-btn-primary" disabled={Boolean(busy) || selected.size !== batchSize} onClick={() => run("batch_wrong_book")}>
                  {busy === "batch_wrong_book" ? reportCopy.batchRunning : reportCopy.batchStart}
                </button>
              </>
            ) : <p className="msc-empty">{reportCopy.batchNeedMore(batchSize)}</p>}
          </div>
        </>
      )}

      {error && <p className="max-insights-error" role="alert">{error}</p>}
      {result && (
        <article className="max-insights-result" aria-live="polite">
          <div className="max-insights-result-meta">
            {reportCopy.insightRange(result.range?.start && result.range?.end ? reportCopy.periodLabel(String(result.range.start), String(result.range.end)) : reportCopy.insightNoDates)}
            <span>{reportCopy.insightSources(String(result.sources?.wrongBook || 0), String(result.sources?.history || 0), String(result.sources?.cards || 0), String(result.sources?.practice || 0))}</span>
          </div>
          <h3>{result.summary}</h3>
          <h4>{reportCopy.findings}</h4>
          <ul>{result.findings?.map((item, index) => <li key={index}>{item}</li>)}</ul>
          <h4>{reportCopy.recommendations}</h4>
          <ul>{result.recommendations?.map((item, index) => <li key={index}>{item}</li>)}</ul>
          {result.trainingGroup && result.trainingGroup.length > 0 && <><h4>{reportCopy.trainingGroup}</h4><ul>{result.trainingGroup.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
          {result.schedule && result.schedule.length > 0 && <><h4>{reportCopy.schedule}</h4><ul>{result.schedule.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
        </article>
      )}
    </section>
  );
}
