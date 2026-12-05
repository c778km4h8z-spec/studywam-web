import { useState } from "react";
import type { User } from "@supabase/supabase-js";
import { useAuth } from "../auth/AuthContext.tsx";
import { supabase } from "../auth/supabase.ts";
import { hasLearningStageChoice, LEARNING_STAGES, normalizeLearningStage } from "../../shared/learningStage.ts";
import { accountCopy } from "../copy/account.ts";

function getLearningStageLabel(value: unknown) {
  const stage = normalizeLearningStage(value);
  return stage ? accountCopy.stages[stage] : accountCopy.stageUnspecified;
}

export default function LearningStageSettings() {
  const { user } = useAuth() as { user: User | null };
  const current = user?.user_metadata?.learning_stage;
  const [selection, setSelection] = useState(normalizeLearningStage(current) || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedInSession, setSavedInSession] = useState(false);
  const [editing, setEditing] = useState(!hasLearningStageChoice(current));
  if (!user) return null;

  const hasSavedSetting = hasLearningStageChoice(current) || savedInSession;
  const savedStageLabel = getLearningStageLabel(normalizeLearningStage(current) || normalizeLearningStage(selection));

  const save = async (value: string) => {
    if (saving || !supabase || (!normalizeLearningStage(value) && value !== "unspecified")) return;
    setSaving(true);
    setError("");
    try {
      const { error: failure } = await supabase.auth.updateUser({ data: { learning_stage: value } });
      if (failure) throw failure;
      // A refresh failure leaves the saved profile intact; automatic refresh will retry.
      try { await supabase.auth.refreshSession(); } catch { /* Best effort. */ }
      setSavedInSession(true);
      setEditing(false);
    } catch {
      setError(accountCopy.stageSaveFailed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="learning-stage" aria-label={accountCopy.stageLabel}>
      <h2>{accountCopy.stageLabel}</h2>
      <p>{accountCopy.stageHint}</p>
      {hasSavedSetting && !editing ? (
        <div className="learning-stage-saved">
          <span className="learning-stage-saved-status" role="status">{accountCopy.saved}</span>
          <span className="learning-stage-saved-value">{accountCopy.currentStage(savedStageLabel)}</span>
          <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm"
            onClick={() => { setEditing(true); setError(""); }}>{accountCopy.change}</button>
        </div>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); void save(selection || "unspecified"); }}>
          <fieldset disabled={saving}>
            <legend className="learning-stage-legend">{accountCopy.chooseStage}</legend>
            <div className="learning-stage-options">
              {LEARNING_STAGES.map(({ key }) => (
                <label key={key}>
                  <input type="radio" name="account-stage" value={key}
                    checked={selection === key} onChange={() => { setSelection(key); setError(""); }} />
                  <span>{accountCopy.stages[key]}</span>
                </label>
              ))}
              <label>
                <input type="radio" name="account-stage" value="" checked={!selection}
                  onChange={() => { setSelection(""); setError(""); }} />
                <span>{accountCopy.stageUnspecified}</span>
              </label>
            </div>
          </fieldset>
          <div className="learning-stage-actions">
            <button type="submit" className="msc-btn msc-btn-primary msc-btn-sm" disabled={saving}>
              {saving ? accountCopy.saving : accountCopy.saveSettings}
            </button>
          </div>
          {error && <p role="status" aria-live="polite" className="msc-error-msg">{error}</p>}
        </form>
      )}
    </section>
  );
}
