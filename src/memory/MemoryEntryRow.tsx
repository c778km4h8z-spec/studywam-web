import { Brain, ChevronRight } from "lucide-react";
import { useAuth } from "../auth/AuthContext.tsx";
import { memoryCopy as copy } from "../copy/memory.ts";
import useLearningMemories from "./useLearningMemories.ts";

/** 「我的」里的入口。功能未开放（开关关闭）或读取失败时不显示，避免给学生一个打不开的入口。 */
export default function MemoryEntryRow({ onOpen, compact = false }: { onOpen?: () => void; compact?: boolean }) {
  const { accessToken, refreshSession } = useAuth();
  const { state } = useLearningMemories(accessToken ? { accessToken, getSession: refreshSession } : null);
  if (!onOpen || state.status !== "ready") return null;
  return (
    <button type="button" className="my-link-row" onClick={onOpen}>
      {!compact && <span className="my-link-icon"><Brain size={18} aria-hidden="true" /></span>}
      <span className="my-link-copy">
        <strong>{copy.title}</strong>
        <span>{copy.entryDescription}</span>
      </span>
      <ChevronRight size={compact ? 17 : 18} aria-hidden="true" />
    </button>
  );
}
