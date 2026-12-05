import Presence, { MotionLayer } from "../ui/Presence.tsx";
import useModalFocus from "../ui/useModalFocus.ts";
import { historyCopy } from "../copy/history.ts";

interface HistoryPruneNoticeProps {
  total: number;
  limit: number;
  busy?: boolean;
  onExport: () => void;
  onSkip: () => void;
}

/**
 * 历史记录裁剪前的一次性提示。
 *
 * 保留上限本身是自动执行的，但"第一次因为上限而删东西"必须先告诉用户，
 * 并把导出备份放在同一个位置——否则老用户升级后打开应用，第 31 条以后的
 * 历史连同图片就静默消失了，没有任何回退办法。
 */
export default function HistoryPruneNotice({ total, limit, busy, onExport, onSkip }: HistoryPruneNoticeProps) {
  return <Presence>{total > limit ? <HistoryPruneDialog total={total} limit={limit} busy={busy} onExport={onExport} onSkip={onSkip} /> : null}</Presence>;
}

function HistoryPruneDialog({ total, limit, busy, onExport, onSkip }: HistoryPruneNoticeProps) {
  const dialogRef = useModalFocus<HTMLDivElement>(true);
  return (
    <MotionLayer className="msc-history-prune-layer" role="alertdialog" aria-modal="true" aria-labelledby="history-prune-title">
      <div ref={dialogRef} className="msc-history-prune-card" tabIndex={-1}>
        <strong id="history-prune-title">{historyCopy.pruneTitle(limit)}</strong>
        <p className="msc-meta">
          {historyCopy.pruneBody(total, total - limit)}
        </p>
        <div className="msc-history-prune-actions">
          <button type="button" className="msc-btn msc-btn-primary" disabled={busy} onClick={onExport}>
            {busy ? historyCopy.exporting : historyCopy.exportFirst}
          </button>
          <button type="button" className="msc-btn msc-btn-ghost" disabled={busy} onClick={onSkip}>
            {historyCopy.skipExport}
          </button>
        </div>
        <p className="msc-meta">
          {historyCopy.pruneOnce}
        </p>
      </div>
    </MotionLayer>
  );
}
