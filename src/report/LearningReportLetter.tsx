import PencilFrame from "../ui/PencilFrame.tsx";
import type {
  LearningReport,
  LearningReportAction,
  LearningReportEvidence,
  LearningReportNextStep,
} from "./reportModel.ts";
import { reportCopy } from "../copy/report.ts";
import { displayTerm } from "../i18n/terms.ts";

type Props = {
  readonly report: LearningReport;
  readonly onAction?: (action: LearningReportAction, target: LearningReportEvidence | LearningReportNextStep) => void;
};

const actionText: Record<LearningReportAction, string> = reportCopy.actions;

export default function LearningReportLetter({ report, onAction }: Props) {
  // With no records yet, the summary sentence says so; four empty blocks add nothing.
  const empty = report.evidence.length === 0 && report.nextSteps.length === 0 && report.distribution.length === 0;
  return (
    <section className="msc-report-letter" aria-labelledby="learning-report-letter-title"><PencilFrame inset={10} />
      <div className="msc-report-letter-heading">
        <div>
          <h2 id="learning-report-letter-title">{reportCopy.letterTitle}</h2>
        </div>
        <span className="msc-report-letter-period">{reportCopy.window(report.period.label)}</span>
      </div>

      <p className="msc-report-letter-summary">{report.summary}</p>

      {!empty && <>
      <div className="msc-report-letter-grid">
        <section className="msc-report-letter-block" aria-labelledby="report-evidence-title">
          <div className="msc-report-letter-block-heading">
            <h3 id="report-evidence-title">{reportCopy.evidenceTitle}</h3>
            <span>{reportCopy.itemCount(report.evidence.length)}</span>
          </div>
          {report.evidence.length > 0 ? (
            <ol className="msc-report-letter-list">
              {report.evidence.map((item) => (
                <li key={item.id} className={!item.available ? "is-unavailable" : undefined}>
                  <button
                    type="button"
                    className="msc-report-letter-evidence-button"
                    onClick={() => onAction?.(item.action, item)}
                    disabled={!onAction || !item.available}
                    aria-label={reportCopy.evidenceAria(item.label, actionText[item.action])}
                  >
                    <strong>{item.label}</strong>
                    <span>{item.detail}</span>
                    <em>{item.available ? actionText[item.action] : reportCopy.recordUnavailableNow}</em>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="msc-meta">{reportCopy.noEvidence}</p>
          )}
        </section>

        <section className="msc-report-letter-block" aria-labelledby="report-next-step-title">
          <div className="msc-report-letter-block-heading">
            <h3 id="report-next-step-title">{reportCopy.nextTitle}</h3>
            <span>{reportCopy.stepCount(report.nextSteps.length)}</span>
          </div>
          {report.nextSteps.length > 0 ? (
            <div className="msc-report-letter-actions">
              {report.nextSteps.map((item) => (
                <div className="msc-report-letter-action" key={item.id}>
                  <div>
                    <strong>{item.label}</strong>
                    <span>{item.detail}</span>
                  </div>
                  <button
                    type="button"
                    className="msc-btn msc-btn-ghost msc-btn-sm"
                    onClick={() => onAction?.(item.action, item)}
                    disabled={!onAction || !item.available}
                  >
                    {item.available ? actionText[item.action] : reportCopy.recordUnavailable}
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="msc-meta">{reportCopy.noNextSteps}</p>
          )}
        </section>
      </div>

      <div className="msc-report-letter-lower-grid">
        <section className="msc-report-letter-change" aria-labelledby="report-change-title">
          <h3 id="report-change-title">{report.change.label}</h3>
          <p>{report.change.detail}</p>
        </section>
        <section className="msc-report-letter-distribution" aria-labelledby="report-distribution-title">
          <h3 id="report-distribution-title">{reportCopy.distributionTitle}</h3>
          {report.distribution.length > 0 ? (
            <ul>
              {report.distribution.map((item) => (
                <li key={item.label}>
                  <span>{displayTerm(item.label)}</span>
                  <strong>{reportCopy.countPercent(item.count, item.percent)}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p className="msc-meta">{reportCopy.noDistribution}</p>
          )}
        </section>
      </div>
      </>}
    </section>
  );
}
