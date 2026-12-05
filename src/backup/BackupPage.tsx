import { intlLocale } from "../i18n/locale.ts";
import Squiggle from "../ui/Squiggle.tsx";
import PencilFrame from "../ui/PencilFrame.tsx";
import "../paper-utility.css";
import { paperUiCopy } from "../copy/paperUi.ts";
import { Cloud, Download, HardDrive, Loader2, ShieldCheck, Upload } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { activateHiddenFileInput } from "../ui/fileInputKeyboard.ts";
import "./backup.css";
import ConversationSyncStatus from "../cloud/ConversationSyncStatus.tsx";
import { notebooksCopy } from "../copy/notebooks.ts";
import { backupCopy } from "../copy/backup.ts";

function formatCloudSyncTime(value: unknown): string {
  if (!value) return backupCopy.neverSynced;
  const date = new Date(value as string);
  if (Number.isNaN(date.getTime())) return backupCopy.unknownTime;
  const elapsed = Math.max(0, Date.now() - date.getTime());
  if (elapsed < 60_000) return backupCopy.justNow;
  if (elapsed < 3_600_000) return backupCopy.minutesAgo(Math.max(1, Math.floor(elapsed / 60_000)));
  if (elapsed < 86_400_000) return backupCopy.hoursAgo(Math.max(1, Math.floor(elapsed / 3_600_000)));
  if (elapsed < 7 * 86_400_000) return backupCopy.daysAgo(Math.max(1, Math.floor(elapsed / 86_400_000)));
  return date.toLocaleString(intlLocale(), {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// 云备份模块的入参：控制器只填它会用到的字段，状态位和计数都允许缺失。
interface CloudBackupProps {
  entitled?: boolean;
  expired?: boolean;
  optIn?: boolean;
  // 控制器返回的状态对象还会带 total 等汇总字段，本模块只读取上面列出的几项；
  // 用索引签名放开额外字段，避免类型把控制器内部结构绑死。
  status?: {
    counts?: { mistake?: ReactNode; flashcard?: ReactNode; history?: ReactNode; notebook?: ReactNode };
    lastSyncAt?: unknown;
    [extra: string]: unknown;
  };
  statusLoading?: boolean;
  statusError?: string;
  syncing?: boolean;
  pendingCount?: number;
  permanentCount?: number;
  payloadTooLargeCount?: number;
  lastError?: string;
  onToggle?: (optIn: boolean) => void;
  onOpenSubscription?: () => void;
  onSync?: () => void;
  // 控制器还透传本模块不读取的字段（例如错题图片的独立云空间权益），用索引签名放开，
  // 避免每次新增透传字段都要改这里。
  [passthrough: string]: unknown;
}

function CloudBackupModule({ cloud = {} }: { cloud?: CloudBackupProps }) {
  const entitled = cloud.entitled === true;
  const expired = cloud.expired === true;
  const status = cloud.status;
  const counts = status?.counts || {};
  const canSync = entitled && cloud.optIn !== false;
  const hasPermanentFailure = (cloud.permanentCount || 0) > (cloud.payloadTooLargeCount || 0);
  const hasPendingFailure = (cloud.pendingCount || 0) > 0;
  const showFailure = canSync && Boolean(cloud.statusError || (cloud.lastError && (hasPendingFailure || hasPermanentFailure)));
  const countsLabel = status
    ? notebooksCopy.backupCounts({ notebooks: Number(counts.notebook || 0), entries: Number(counts.mistake || 0), flashcards: Number(counts.flashcard || 0), history: Number(counts.history || 0) })
      : cloud.statusLoading
        ? backupCopy.loading
        : "—";

  return (
    <section
      className={`msc-cloud-backup${!entitled ? " is-disabled" : ""}`}
      aria-labelledby="cloud-backup-title"
    ><PencilFrame inset={10} />
      <div className="msc-cloud-backup-header">
        <div className="msc-cloud-backup-title">
          <span className="msc-cloud-backup-icon" aria-hidden="true"><Cloud size={18} /></span>
          <div>
            <h3 id="cloud-backup-title">{backupCopy.cloudTitle}</h3>
            <p>{notebooksCopy.cloudBackupDescription}</p>
          </div>
        </div>
        <label className="msc-cloud-toggle">
          <span className="msc-cloud-toggle-label">
            {entitled ? (cloud.optIn === false ? backupCopy.paused : backupCopy.on) : backupCopy.notAvailable}
          </span>
          <input
            type="checkbox"
            checked={entitled && cloud.optIn !== false}
            disabled={!entitled}
            onChange={(event) => cloud.onToggle?.(event.target.checked)}
            aria-label={backupCopy.toggle}
          />
          <span className="msc-cloud-toggle-track" aria-hidden="true"><span /></span>
        </label>
      </div>

      {!entitled && expired && (
        <p className="msc-cloud-warning">{paperUiCopy.backupExpired}</p>
      )}

      {!entitled && !expired ? (
        <div className="msc-cloud-upgrade">
          <span>{backupCopy.needsPaid}</span>
          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={cloud.onOpenSubscription}>
            {backupCopy.seePlans}
          </button>
        </div>
      ) : (
        <>
          {entitled && cloud.optIn === false && (
            <p className="msc-cloud-info">{backupCopy.pausedInfo}</p>
          )}
          <div className="msc-cloud-status" aria-live="polite" aria-busy={cloud.statusLoading || cloud.syncing}>
            <div className="msc-cloud-status-row">
              <span>{notebooksCopy.cloudBackupSummaryLabel}</span>
              <strong>{countsLabel}</strong>
            </div>
            <div className="msc-cloud-status-row msc-cloud-last-sync">
              <span>{backupCopy.lastSync}</span>
              <strong>{formatCloudSyncTime(status?.lastSyncAt)}</strong>
              <button
                type="button"
                className="msc-btn msc-btn-ghost msc-btn-sm msc-cloud-sync-button"
                disabled={!canSync || cloud.syncing}
                onClick={cloud.onSync}
              >
                {cloud.syncing && <Loader2 size={13} className="msc-spin" />}
                {cloud.syncing ? backupCopy.syncing : backupCopy.syncNow}
              </button>
            </div>
          </div>

          <ConversationSyncStatus />
          {(cloud.pendingCount || 0) > 0 && (
            <p className="msc-cloud-info">{backupCopy.pending(cloud.pendingCount || 0)}</p>
          )}
          {(cloud.payloadTooLargeCount || 0) > 0 && (
            <p className="msc-cloud-warning">
              {backupCopy.tooLarge(cloud.payloadTooLargeCount || 0)}
            </p>
          )}
          {showFailure && (
            <button
              type="button"
              className="msc-cloud-failure"
              disabled={!canSync || cloud.syncing}
              onClick={cloud.onSync}
            >
              {backupCopy.syncFailed}
            </button>
          )}
        </>
      )}

      <p className="msc-cloud-image-note">
        {notebooksCopy.backup.cloudImageNote}
      </p>
    </section>
  );
}

interface BackupPageProps {
  counts: { notebooks?: ReactNode; entries: ReactNode; flashcards: ReactNode; history: ReactNode; images: ReactNode };
  imageBytesLabel: ReactNode;
  busy?: string | boolean;
  notice?: ReactNode;
  error?: ReactNode;
  onExport: () => void;
  onImport: (file: File) => void;
  onRestoreMigrationSnapshot?: () => void;
  cloudBackup?: CloudBackupProps;
}

export default function BackupPage({
  counts,
  imageBytesLabel,
  busy,
  notice,
  error,
  onExport,
  onImport,
  onRestoreMigrationSnapshot,
  cloudBackup,
}: BackupPageProps) {
  // 本人排查迁移问题时可在备份页按 Alt/Option + Shift + R，普通用户不会
  // 看到这个入口。按钮同时保留 data 属性，方便在真机远程调试时触发。
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || !event.shiftKey || event.key.toLowerCase() !== "r") return;
      event.preventDefault();
      onRestoreMigrationSnapshot?.();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onRestoreMigrationSnapshot]);

  return (
    <section className="msc-backup-page paper-utility-page" aria-labelledby="backup-title">
      <div className="msc-backup-heading">
        <div>
          <h2 id="backup-title">{backupCopy.localTitle}<Squiggle width={100}/></h2>
          <p>{backupCopy.localLead}</p>
        </div>
        <HardDrive size={26} aria-hidden="true" />
      </div>

      <dl className="msc-backup-summary" aria-label={backupCopy.summaryLabel}>
        <div><dt>{notebooksCopy.backupNotebookLabel}</dt><dd>{counts.notebooks ?? 0}</dd></div>
        <div><dt>{backupCopy.mistakes}</dt><dd>{counts.entries}</dd></div>
        <div><dt>{backupCopy.cards}</dt><dd>{counts.flashcards}</dd></div>
        <div><dt>{backupCopy.history}</dt><dd>{counts.history}</dd></div>
        <div><dt>{backupCopy.images}</dt><dd>{backupCopy.imageCount(Number(counts.images) || 0, String(imageBytesLabel))}</dd></div>
      </dl>

      <div className="msc-backup-actions">
        <section><PencilFrame inset={10} />
          <div>
            <h3>{backupCopy.exportTitle}</h3>
            <p>{backupCopy.exportBefore} <code>.studywam.json</code> {backupCopy.exportAfter}</p>
          </div>
          <button type="button" className="msc-btn msc-btn-primary" onClick={onExport} disabled={Boolean(busy)}>
            {busy === "export" ? <Loader2 size={15} className="msc-spin" /> : <Download size={15} />}
            {busy === "export" ? backupCopy.packing : backupCopy.exportFile}
          </button>
        </section>

        <section>
          <div>
            <h3>{backupCopy.importTitle}</h3>
            <p>{notebooksCopy.backupImportDescription}</p>
          </div>
          <label
            className={`msc-btn msc-btn-ghost${busy ? " is-disabled" : ""}`}
            role="button"
            tabIndex={busy ? -1 : 0}
            aria-disabled={busy ? true : undefined}
            onKeyDown={activateHiddenFileInput}
          >
            {busy === "import" ? <Loader2 size={15} className="msc-spin" /> : <Upload size={15} />}
            {busy === "import" ? backupCopy.restoring : backupCopy.chooseFile}
            <input
              type="file"
              accept=".json,application/json"
              className="msc-visually-hidden"
              tabIndex={-1}
              disabled={Boolean(busy)}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) onImport(file);
                event.target.value = "";
              }}
            />
          </label>
        </section>
      </div>

      <CloudBackupModule cloud={cloudBackup} />

      <div className="msc-backup-privacy">
        <ShieldCheck size={18} aria-hidden="true" />
        <p>{backupCopy.privacy}</p>
      </div>

      <div className="msc-backup-feedback" aria-live="polite">
        {error && <p className="msc-error-msg">{error}</p>}
        {notice && <p className="msc-saved-msg">{notice}</p>}
      </div>

      <button
        type="button"
        className="msc-backup-recovery-trigger"
        data-migration-recovery="true"
        aria-hidden="true"
        tabIndex={-1}
        onClick={onRestoreMigrationSnapshot}
      >
        {backupCopy.restoreSnapshot}
      </button>
    </section>
  );
}
