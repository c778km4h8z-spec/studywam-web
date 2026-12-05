import { useEffect, useRef, useState } from "react";
import { useFeatureAuth } from "../community/useFeatureAuth.ts";
import { featureRequest } from "../community/request.ts";
import { clearAccountLocalData } from "../community/accountData.ts";
import { ACCOUNT_DELETE_CONFIRMATION } from "../../shared/accountDeletion.ts";
import { accountDeletionCopy as copy } from "../copy/accountDeletion.ts";
import { restrictedCopy } from "../copy/restricted.ts";
import { useTimeTheme } from "../theme.ts";
import { RootShellMarker } from "../app/rootFlags.ts";

// Rendered outside account runtime providers: their autosave/sync work is unmounted
// before local cleanup begins, so stale in-memory data cannot repopulate storage.
export default function AccountDeletionProgress({ autoStart }: { autoStart: boolean }) {
  const { user, accessToken, refreshSession, signOut, clearSession } = useFeatureAuth();
  const theme = useTimeTheme();
  const [attempt, setAttempt] = useState(autoStart ? 1 : 0);
  const [status, setStatus] = useState<"idle" | "busy" | "failed" | "done">("idle");
  const [error, setError] = useState("");
  const [localFailed, setLocalFailed] = useState(false);
  const operation = useRef<{ attempt: number; promise: Promise<boolean> } | null>(null);
  useEffect(() => {
    if (!attempt) return;
    let active = true;
    setStatus("busy"); setError("");
    if (operation.current?.attempt !== attempt) {
      const ownerId = user.id;
      const promise = (async () => {
        const result = await featureRequest("account-status", { action: "deleteSelf", confirmation: ACCOUNT_DELETE_CONFIRMATION }, { accessToken, getSession: refreshSession });
        if (result.deleted !== true) throw new Error(copy.failed);
        try { await clearAccountLocalData(ownerId); return false; } catch { return true; }
      })();
      operation.current = { attempt, promise };
    }
    void operation.current.promise.then(failed => { if (active) { setLocalFailed(failed); setStatus("done"); } }).catch(cause => {
      if (active) { setError(cause instanceof Error ? cause.message : ""); setStatus("failed"); }
    });
    return () => { active = false; };
  }, [attempt, user.id, accessToken, refreshSession]);
  const finish = async () => { try { await signOut(); } catch { /* The deleted identity must still leave the local session. */ } finally { clearSession(); } };
  return <div className="msc-app restricted-shell" data-theme={theme}><RootShellMarker shell="msc-app" theme={theme} /><main className="my-page restricted-page"><section className="community-panel">
    <h1>{status === "done" ? copy.done : copy.title}</h1>
    {status === "busy" ? <p role="status">{copy.pending} {copy.pendingNote}</p> : status === "done" ? <>
      <p role={localFailed ? "alert" : "status"}>{localFailed ? restrictedCopy.localNotCleared : copy.cleared}</p>
      <button type="button" className="msc-btn" onClick={() => void finish()}>{copy.finish}</button>
    </> : <>
      <p role="alert">{copy.failed}</p>{error && <p className="msc-error-msg">{error}</p>}
      <button type="button" className="msc-btn msc-btn-red" onClick={() => setAttempt(value => value + 1)}>{copy.retry}</button>
      <button type="button" className="msc-btn msc-btn-ghost" onClick={() => void finish()}>{restrictedCopy.signOut}</button>
    </>}
  </section></main></div>;
}
