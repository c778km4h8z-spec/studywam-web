import { useLocation } from "react-router-dom";
import LearningProposals from "./LearningProposals.tsx";
import { useAuth } from "../auth/AuthContext.tsx";
import MemoryPage from "./MemoryPage.tsx";
import { importRequested } from "./MemoryImport.tsx";
import useTeammateNotes from "./CompanionMemories.tsx";
import useLearningMemories from "./useLearningMemories.ts";
import MemorySettingsToggles from "./MemorySettingsToggles.tsx";
import useMemorySettings from "./useMemorySettings.ts";
import { useRoster } from "../teammates/rosterStorage.ts";
import { useTeacherProfile } from "../teammates/teacherProfile.ts";
import { teammateName } from "../teammates/teammateName.ts";

export type MemoryRouteViewProps = {
  onOpenSubscription?: () => void;
  onOpenEntry?: (entryId: string) => void;
  onOpenConversation?: (sessionId: string) => void;
};

/** 「AI 记住的内容」页：数据只在这一页读取，路由卸载时一并释放。 */
export default function MemoryRouteView(props: MemoryRouteViewProps) {
  const { accessToken, refreshSession, user } = useAuth();
  const memories = useLearningMemories(accessToken ? { accessToken, getSession: refreshSession } : null);
  const { search } = useLocation();
  const notes = useTeammateNotes();
  const settings = useMemorySettings();
  const ownerId = user?.id || "", roster = useRoster(ownerId), teacher = useTeacherProfile(ownerId);
  const names = { ...Object.fromEntries(roster.members.map(member => [member.id, { name: member.name }])), teacher: { name: teacher.name } };
  return <MemoryPage {...props} {...memories} importOpen={importRequested(search)} companionName={id => teammateName(id, names)} teammates={notes?.teammates} onForgetNote={notes?.forget}
    settings={<>{settings.available && <MemorySettingsToggles value={settings.value} onSave={settings.save} />}<LearningProposals key={ownerId} onAccepted={memories.reload} /></>} />;
}
