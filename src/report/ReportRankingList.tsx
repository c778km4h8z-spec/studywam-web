import { percentFor } from "./wrongBookStats.ts";
import { reportCopy } from "../copy/report.ts";

export interface ReportRankingListProps {
  rows: Array<{ name: string; count: number; fill: string; aggregate?: boolean; classCount?: number }>;
  total: number;
  scrollable?: boolean;
}

export default function ReportRankingList({ rows, total, scrollable = false }: ReportRankingListProps) {
  return (
    <div className={scrollable ? "msc-report-list" : "msc-report-ranking"}>
      {rows.map((row) => (
        <div className="msc-report-row" key={row.name}>
          <span className="msc-report-row-name">
            {row.aggregate ? reportCopy.restTypes(row.classCount || 0) : row.name}
          </span>
          <span className="msc-report-row-value">
            {reportCopy.tooltipValue(row.count, percentFor(row.count, total))}
          </span>
        </div>
      ))}
    </div>
  );
}

