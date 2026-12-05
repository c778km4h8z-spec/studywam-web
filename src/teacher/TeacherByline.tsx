import { useOptionalAuth } from "../auth/AuthContext.tsx";
import SpeakerBadge from "../teammates/SpeakerBadge.tsx";
import { useTeacherProfile } from "../teammates/teacherProfile.ts";
import "./teacherByline.css";

export function useTeacherDisplayName(ownerId?: string): string {
  const auth = useOptionalAuth();
  return useTeacherProfile(ownerId || auth?.user?.id || "").name;
}

/** Avatar plus the teacher's current name. `small` is the compact form used on the home review prompt. */
export default function TeacherByline({ size = "regular", ownerId }: { size?: "regular" | "small"; ownerId?: string }) {
  const name = useTeacherDisplayName(ownerId);
  return (
    <span className={`msc-teacher-byline${size === "small" ? " is-small" : ""}`} data-speaker="teacher">
      <SpeakerBadge id="teacher" name={name} />
      <span className="msc-teacher-byline-name">{name}</span>
    </span>
  );
}
