import { useMemo, useState } from "react";
import {
  evaluateNewDeviceRecovery,
  markNewDeviceImportDismissed,
  markNewDeviceImportStarted,
  readNewDeviceImportSeen,
  type NewDeviceLocalCounts,
} from "./newDeviceRecovery.ts";
import "./newDevicePrompt.css";
import { backupCopy } from "../copy/backup.ts";

type Props = {
  userId?: string | null;
  localReady: boolean;
  historyReady: boolean;
  accountReady: boolean;
  cloudSync: boolean;
  accountCreatedAt?: string | null;
  localCounts: NewDeviceLocalCounts;
  onOpenBackup?: () => void;
};

/**
 * 免费账号换设备时的一次性提醒（付费账号的记录会自动同步，不显示）。
 * 只打开既有的「备份与恢复」页，由学生手动导入旧设备导出的文件。
 */
export default function NewDeviceImportPrompt({
  userId,
  localReady,
  historyReady,
  accountReady,
  cloudSync,
  accountCreatedAt = null,
  localCounts,
  onOpenBackup,
}: Props) {
  const accountId = String(userId || "").trim();
  const [seen, setSeen] = useState(() => readNewDeviceImportSeen(accountId));
  const decision = useMemo(() => evaluateNewDeviceRecovery({
    localReady,
    historyReady,
    accountReady,
    cloudSync,
    accountCreatedAt,
    localCounts,
    seen,
  }), [accountCreatedAt, accountReady, cloudSync, historyReady, localCounts, localReady, seen]);

  if (!accountId || !decision.show) return null;

  const dismiss = () => {
    markNewDeviceImportDismissed(accountId);
    setSeen(true);
  };

  const openBackup = () => {
    markNewDeviceImportStarted(accountId);
    setSeen(true);
    onOpenBackup?.();
  };

  return (
    <aside className="msc-new-device-prompt" aria-labelledby="new-device-import-title">
      <div className="msc-new-device-prompt-copy">
        <p className="msc-new-device-kicker">{backupCopy.newDeviceKicker}</p>
        <h2 id="new-device-import-title">{backupCopy.newDeviceTitle}</h2>
        <p>
          {backupCopy.newDeviceBody}
        </p>
        <p className="msc-new-device-note">
          {backupCopy.newDeviceNote}
        </p>
      </div>
      <div className="msc-new-device-actions">
        <button
          type="button"
          className="msc-btn msc-btn-primary msc-btn-sm"
          onClick={openBackup}
        >
          {backupCopy.goBackup}
        </button>
        <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" onClick={dismiss}>
          {backupCopy.notNow}
        </button>
      </div>
    </aside>
  );
}
