import { useEffect, useState } from "react";
import { defaultTeacherProfile, validTeacher, type TeacherBotProfile } from "../../shared/botProfiles.ts";
import { ACCOUNT_LOCAL_STORAGE_KEYS, readAccountStorageValue, writeAccountStorageValue } from "../account/localAccountStorage.ts";
import { getLocale } from "../i18n/locale.ts";

/** The single teacher's persona, per account on this device. Teammates live in the roster. */
const CHANGED = "studywam:teacher-profile-changed";

export function readTeacherProfile(ownerId: string): TeacherBotProfile | null {
  if (!ownerId) return null;
  try {
    const raw = readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teacherProfile);
    const value = raw ? JSON.parse(raw) : null;
    return validTeacher(value) ? value : null;
  } catch { return null; }
}

export const effectiveTeacherProfile = (ownerId: string): TeacherBotProfile => readTeacherProfile(ownerId) || defaultTeacherProfile(getLocale());

/** When this device last saved the teacher's persona (cloud sync keeps the newer one). */
export function teacherProfileUpdatedAt(ownerId: string): string | null {
  const value = ownerId ? readAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teacherProfileUpdatedAt) : null;
  return value && Number.isFinite(Date.parse(value)) ? value : null;
}

export function saveTeacherProfile(ownerId: string, profile: TeacherBotProfile, updatedAt = new Date().toISOString()): void {
  if (!ownerId || !validTeacher(profile)) throw new Error("invalid_teacher_profile");
  writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teacherProfile, JSON.stringify(profile));
  writeAccountStorageValue(ownerId, ACCOUNT_LOCAL_STORAGE_KEYS.teacherProfileUpdatedAt, updatedAt);
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: ownerId }));
}

export function useTeacherProfile(ownerId: string): TeacherBotProfile {
  const [profile, setProfile] = useState(() => effectiveTeacherProfile(ownerId));
  useEffect(() => {
    const reload = () => setProfile(effectiveTeacherProfile(ownerId));
    reload();
    window.addEventListener(CHANGED, reload); window.addEventListener("storage", reload);
    return () => { window.removeEventListener(CHANGED, reload); window.removeEventListener("storage", reload); };
  }, [ownerId]);
  return profile;
}
