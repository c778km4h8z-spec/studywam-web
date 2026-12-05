import { useAuth } from "../auth/AuthContext.tsx";
import { forgetRosterMemory } from "../../shared/teammateRoster.ts";
import { readRoster, saveRoster, useRoster } from "../teammates/rosterStorage.ts";

export type TeammateNotes = { id: string; name: string; notes: string[] };

/** What teammates noted about the learner themselves (the hidden state memory in the roster, synced with it).
 * MemoryPage renders it as the teammates area, next to the learning memories scoped to the same teammate. */
export default function useTeammateNotes(): { teammates: TeammateNotes[]; forget: (teammateId: string, index: number) => void } | null {
  const { user } = useAuth();
  const ownerId = user?.id || "";
  const roster = useRoster(ownerId);
  if (!ownerId) return null;
  return {
    teammates: roster.members.map(member => ({ id: member.id, name: member.name, notes: member.state?.memory || [] })),
    forget: (teammateId, index) => saveRoster(ownerId, forgetRosterMemory(readRoster(ownerId), teammateId, index)),
  };
}
