import { paperUiCopy } from "../copy/paperUi.ts";
import { useAppTheme } from "../theme.ts";
import { useState } from "react";
import { useFeatureAuth } from "./useFeatureAuth.ts";
import { featureRequest } from "./request.ts";
import {
  clearAccountLocalData,
  exportRestrictedAccount,
} from "./accountData.ts";
import { restrictedCopy } from "../copy/restricted.ts";
import { deletionConfirmationFor } from "./accountDeletionInput.ts";
import { intlLocale } from "../i18n/locale.ts";
import { RootShellMarker } from "../app/rootFlags.ts";
export type RestrictedState = {
  banned: boolean;
  deleting?: boolean;
  reason: string;
  bannedAt: string | null;
  deleteAfter: string | null;
  purgedAt: string | null;
  appealEmail: string;
};
export default function RestrictedAccountPage({
  state,
  onRetry,
}: {
  state: RestrictedState;
  onRetry: () => void;
}) {
  const theme = useAppTheme();
  const { user, accessToken, refreshSession, signOut, clearSession } =
    useFeatureAuth();
  const owner = user as { id: string; email?: string };
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [confirmation, setConfirmation] = useState("");
  const expired = Boolean(
    state.purgedAt && state.bannedAt && state.purgedAt >= state.bannedAt,
  );
  async function exportData() {
    setBusy("export");
    setError("");
    try {
      const missing = await exportRestrictedAccount(owner.id, {
        accessToken,
        getSession: refreshSession,
      });
      setNotice(
        restrictedCopy.exportStarted(missing),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function deleteData() {
    const token = deletionConfirmationFor(confirmation);
    if (!token) return;
    setBusy("delete");
    setError("");
    try {
      await featureRequest(
        "account-status",
        { action: "delete", confirmation: token },
        { accessToken, getSession: refreshSession },
      );
      try {
        await clearAccountLocalData(owner.id);
      } catch {
        setNotice(
          restrictedCopy.localNotCleared,
        );
        return;
      }
      await signOut();
      clearSession();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const mail = state.appealEmail
    ? `mailto:${state.appealEmail}?subject=${encodeURIComponent(restrictedCopy.appealSubject)}&body=${encodeURIComponent(restrictedCopy.appealBody(owner.email || "", owner.id))}`
    : "";
  return (
    <div className="msc-app restricted-shell" data-theme={theme}>
      <RootShellMarker shell="msc-app" theme={theme} />
      <main className="my-page restricted-page">
        <section className="community-panel">
          <h1>{restrictedCopy.title}</h1>
          <p>{owner.email}</p>
          <p>
            <strong>{restrictedCopy.reasonLabel}</strong>
            {state.reason}
          </p>
          <p>
            {restrictedCopy.intro}
          </p>
          <h2>{restrictedCopy.exportTitle}</h2>
          {expired ? (
            <p>{restrictedCopy.retentionOver}</p>
          ) : (
            <>
              <p>
                {restrictedCopy.retention(state.deleteAfter ? new Date(state.deleteAfter).toLocaleString(intlLocale()) : "")}{paperUiCopy.retentionEnd}</p>
              <button
                className="msc-btn msc-btn-primary"
                disabled={!!busy}
                onClick={exportData}
              >
                {busy === "export" ? restrictedCopy.exporting : restrictedCopy.export}
              </button>
              <p>
                {restrictedCopy.exportNote}
              </p>
            </>
          )}
          <h2>{restrictedCopy.appealTitle}</h2>
          {mail ? (
            <>
              <p>{restrictedCopy.appealHint}</p>
              <a className="msc-btn msc-btn-ghost" href={mail}>
                {restrictedCopy.appealLink(state.appealEmail)}
              </a>
            </>
          ) : (
            <p role="alert">{restrictedCopy.appealMissing}</p>
          )}
          <details>
            <summary>{restrictedCopy.deleteTitle}</summary>
            <p>
              {restrictedCopy.deleteWarning}
            </p>
            <label htmlFor="delete-confirmation">
              {restrictedCopy.deleteLabel(restrictedCopy.deletePhrase)}
            </label>
            <input
              id="delete-confirmation"
              className="msc-input"
              autoComplete="off"
              value={confirmation}
              disabled={!!busy}
              onChange={(e) => setConfirmation(e.target.value)}
            />
            <div className="community-actions">
              <button
                className="msc-btn msc-btn-red"
                disabled={!!busy || !deletionConfirmationFor(confirmation)}
                onClick={deleteData}
              >
                {busy === "delete" ? restrictedCopy.deleting : restrictedCopy.delete}
              </button>
            </div>
          </details>
          {error && (
            <p role="alert" className="community-error">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          <div className="community-actions">
            <button
              className="msc-btn msc-btn-ghost"
              disabled={!!busy}
              onClick={onRetry}
            >
              {restrictedCopy.recheck}
            </button>
            <button
              className="msc-btn msc-btn-ghost"
              disabled={!!busy}
              onClick={signOut}
            >
              {restrictedCopy.signOut}
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
