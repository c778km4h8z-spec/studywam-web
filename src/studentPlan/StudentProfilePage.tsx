import LoadingShimmer from "../ui/LoadingShimmer.tsx";
import { useRef, useState } from "react";
import { validateProfilePatch } from "../../shared/studentPlan.ts";
import { studentPlanCopy as copy } from "../copy/studentPlan.ts";
import { intlLocale } from "../i18n/locale.ts";
import LearningStageSettings from "../account/LearningStageSettings.tsx";
import { ProfileFields } from "./ProfileFields.tsx";
import { profileChanges, profileDraft } from "./profileDraft.ts";
import { useStudentPlan, type StudentPlanState } from "./useStudentPlan.ts";
import "./studentPlan.css";
export function StudentProfileForm({ plan }: { plan: StudentPlanState }) {
  const [initial, setInitial] = useState(() => profileDraft(plan.profile));
  const [draft, setDraft] = useState(initial);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const onSave = async () => {
    if (lock.current) return;
    const patch = profileChanges(initial, draft);
    if (!Object.keys(patch).length) { setSaved(true); return; }
    if (!validateProfilePatch(patch).ok) { setError(copy.invalid); return; }
    lock.current = true; setBusy(true); setError(""); setSaved(false);
    try {
      const result = await plan.saveProfile(patch);
      if (!result) throw new Error(copy.requestFailed);
      const next = profileDraft(result.profile);
      setDraft(next); setInitial(next); setSaved(true);
    } catch (failure) { setError(failure instanceof Error ? failure.message : copy.requestFailed); }
    finally { lock.current = false; setBusy(false); }
  };
  const limits = plan.limits;
  const format = (n: number) => new Intl.NumberFormat(intlLocale()).format(n);
  return <section className="student-plan" aria-label={copy.title}>
    <h1>{copy.title}</h1><p>{copy.hint}</p>
    <form onSubmit={event => { event.preventDefault(); void onSave(); }}>
      <fieldset disabled={busy} className="student-plan-fields"><ProfileFields draft={draft} onChange={next => { setDraft(next); setSaved(false); }} /></fieldset>
      {error && <p role="alert">{error}</p>}{plan.error && <p className="student-plan-note" role="status">{plan.error}</p>}{saved && <p role="status">{copy.saved}</p>}
      <div className="student-plan-actions"><button type="submit" className="msc-btn msc-btn-primary" disabled={busy || plan.loading}>{busy ? copy.saving : copy.save}</button><button type="button" className="msc-btn msc-btn-ghost" disabled={busy || plan.loading} onClick={() => void plan.refresh().then(() => setError(""), failure => setError(failure instanceof Error ? failure.message : copy.requestFailed))}>{error || plan.error ? copy.retry : copy.refresh}</button></div>
    </form>
    {limits && <p>{copy.limits(format(limits.openExams), format(limits.openTasks), format(limits.tasksPerAdd), format(limits.closedTaskRetentionDays), format(limits.doneExamWindowDays), format(limits.closedTaskWindowDays))}</p>}
  </section>;
}
export default function StudentProfilePage() {
  const plan = useStudentPlan();
  if (!plan.enabled) return null;
  if (!plan.accountId) return <p>{copy.signIn}</p>;
  return <>
    <LearningStageSettings key={`profile-stage:${plan.accountId}`} />
    {!plan.data ? (plan.error
      ? <p className="student-plan-note" role="status">{plan.error} <button type="button" className="msc-btn msc-btn-ghost msc-btn-sm" disabled={plan.loading} onClick={() => void plan.refresh().catch(() => {})}>{copy.retry}</button></p>
      : <section className="student-plan"><LoadingShimmer variant="profile" label={copy.loading} expiresAfterMs={null} /></section>) : <StudentProfileForm key={plan.accountId} plan={plan} />}
  </>;
}
