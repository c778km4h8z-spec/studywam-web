import { useState } from "react";
import { notionCopy as copy } from "../copy/notion.ts";
import NotionImportPanel from "./NotionImportPanel.tsx";
import ExportRecoveryPanel from "./ExportRecoveryPanel.tsx";
import useNotionConnection from "./useNotionConnection.ts";
import { isNativeApp } from "./notionLogic.ts";
import "./notion.css";

/** 「我的」页的 Notion 连接卡片。只在 VITE_NOTION_MCP_ENABLED 打开时由 MyPage 渲染。 */
export default function NotionConnectionCard() {
  const conn = useNotionConnection();
  const [importOpen, setImportOpen] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const native = isNativeApp();
  const { state, busy } = conn;

  // 服务端没开（enabled=false）时整张卡片不显示，和前端开关关闭的效果一致。
  if (state.phase === "ready" && !state.status.enabled) return null;

  const status = state.phase === "ready" ? state.status : null;
  const connected = Boolean(status?.connected);
  const needsReconnect = Boolean(status?.needsReconnect);
  const linkUrl = conn.exportUrl || status?.exportPageUrl || "";

  const connectButton = (label: string) => native
    ? <p className="notion-meta">{copy.nativeWebOnly}</p>
    : <button type="button" className="msc-btn msc-btn-primary" disabled={busy !== ""} onClick={() => void conn.connect()}>
        {busy === "connect" ? copy.connecting : label}
      </button>;

  return (
    <section className="notion-card" aria-labelledby="notion-card-title">
      <h2 id="notion-card-title">{copy.title}</h2>

      {conn.notice && (
        <p className={`notion-notice notion-notice-${conn.notice}`} role="status">
          <span>{copy.notices[conn.notice]}</span>
          <button type="button" className="msc-btn msc-btn-text" aria-label={copy.dismissNotice} onClick={conn.dismissNotice}>×</button>
        </p>
      )}

      {state.phase === "loading" && <p className="notion-meta" role="status">{copy.statusLoading}</p>}
      {state.phase === "error" && <>
        <p className="notion-meta" role="alert">{copy.statusFailed}</p>
        <div className="notion-actions"><button type="button" className="msc-btn msc-btn-secondary" onClick={() => void conn.reload()}>{copy.retry}</button></div>
      </>}

      {status && !connected && !needsReconnect && <>
        <p className="notion-meta">{copy.intro}</p>
        <div className="notion-actions">{connectButton(copy.connect)}</div>
      </>}

      {status && needsReconnect && <>
        <p className="notion-meta">{copy.needsReconnectText}</p>
        <div className="notion-actions">{connectButton(copy.reconnect)}</div>
      </>}

      {status && connected && <>
        <p className="notion-meta">{status.workspaceName ? copy.connectedTo(status.workspaceName) : copy.connectedPlain}</p>
        <div className="notion-actions notion-actions-wrap">
          <button type="button" className="msc-btn msc-btn-secondary" disabled={busy !== ""} onClick={() => void conn.exportNow()}>
            {busy === "export" ? copy.exporting : copy.exportButton}
          </button>
          <button type="button" className="msc-btn msc-btn-secondary" aria-expanded={importOpen} onClick={() => setImportOpen((open) => !open)}>
            {importOpen ? copy.importClose : copy.importButton}
          </button>
          {!confirmDisconnect && (
            <button type="button" className="msc-btn msc-btn-text" disabled={busy !== ""} onClick={() => setConfirmDisconnect(true)}>
              {busy === "disconnect" ? copy.disconnecting : copy.disconnect}
            </button>
          )}
        </div>
        {conn.exportUrl && <p className="notion-meta" role="status">{copy.exportDone}</p>}
        {linkUrl && (
          <p><a href={linkUrl} target="_blank" rel="noopener noreferrer">{copy.openExport}</a></p>
        )}
        {confirmDisconnect && (
          <div className="notion-confirm" role="alertdialog" aria-label={copy.disconnect}>
            <p>{copy.disconnectConfirm}</p>
            <div className="notion-actions">
              <button type="button" className="msc-btn msc-btn-text" onClick={() => setConfirmDisconnect(false)}>{copy.cancel}</button>
              <button type="button" className="msc-btn msc-btn-primary" disabled={busy !== ""}
                onClick={() => { setConfirmDisconnect(false); setImportOpen(false); void conn.disconnect(); }}>{copy.disconnectConfirmYes}</button>
            </div>
          </div>
        )}
        {status?.exportNeedsRecovery && <ExportRecoveryPanel getOptions={conn.requestOptions} onRecovered={conn.reload} />}
        {importOpen && <NotionImportPanel getOptions={conn.requestOptions} />}
      </>}

      {conn.actionError && <p className="notion-error" role="alert">{conn.actionError}</p>}
    </section>
  );
}
