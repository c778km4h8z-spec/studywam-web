import { EMPTY_PROFILE_VALUES, PROFILE_FIELDS, type ProfilePatch, type StudentProfile } from "../../shared/studentPlan.ts";
export type ProfileDraft = Required<Omit<ProfilePatch, "onboarded">>;
export function profileDraft(profile: StudentProfile | null): ProfileDraft {
  const source = profile ?? EMPTY_PROFILE_VALUES;
  return { gradeYear: source.gradeYear, subjects: [...source.subjects], textbooks: { ...source.textbooks }, region: source.region, weeklyMinutes: source.weeklyMinutes, goal: source.goal, worrySubject: source.worrySubject, worryNote: source.worryNote, portrait: source.portrait, portraitDisabled: source.portraitDisabled };
}
/** Saving an unrelated field must not mark every AI-supplied field as student-edited. */
export function profileChanges(initial: ProfileDraft, draft: ProfileDraft): ProfilePatch {
  const patch: ProfilePatch = {};
  for (const key of [...PROFILE_FIELDS, "portraitDisabled"] as const) {
    if (JSON.stringify(initial[key]) !== JSON.stringify(draft[key])) Object.assign(patch, { [key]: draft[key] });
  }
  return patch;
}
