import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { featureRequest } from "../community/request.ts";
import { maxGiftAdminCopy as copy } from "../copy/maxGiftAdmin.ts";

export default function MaxGiftAdminSwitch() {
  const { accessToken, refreshSession } = useAuth();
  const [visible, setVisible] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const request = useCallback(async (next?: boolean) => {
    if (!accessToken || pending.current) return;
    const controller = new AbortController(); pending.current = controller;
    setBusy(true); setError(false);
    try {
      const result = await featureRequest("app-settings", {
        action: next === undefined ? "getMaxGiftVisibility" : "setMaxGiftVisibility",
        ...(next === undefined ? {} : { visible: next }),
      }, { accessToken, getSession: refreshSession, signal: controller.signal });
      if (typeof result.visible !== "boolean") throw new Error("invalid_visibility_response");
      if (!controller.signal.aborted) setVisible(result.visible);
    } catch { if (!controller.signal.aborted) setError(true); }
    finally {
      if (pending.current === controller) pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [accessToken, refreshSession]);
  useEffect(() => {
    setVisible(null); void request();
    return () => { pending.current?.abort(); pending.current = null; };
  }, [request]);
  return <>
    <div className="my-admin-setting">
      <div><strong>{copy.title}</strong><span>{visible === null ? copy.loading : visible ? copy.enabled : copy.disabled}</span></div>
      <label className="my-mode-switch">
        <input type="checkbox" aria-label={copy.label} checked={visible === true} disabled={busy || visible === null}
          onChange={event => { void request(event.target.checked); }} />
        <span className="my-mode-switch-track" aria-hidden="true" />
      </label>
    </div>
    {busy && visible !== null && <p className="my-mode-status" role="status">{copy.saving}</p>}
    {error && <p className="my-error" role="alert">{copy.failed} <button type="button" className="msc-btn msc-btn-ghost" disabled={busy} onClick={() => { void request(); }}>{copy.retry}</button></p>}
  </>;
}
