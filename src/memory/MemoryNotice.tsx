import { Link } from "react-router-dom";
import { memoryCopy } from "../copy/memory.ts";
import { pathForTab } from "../navigation.ts";
import { useMemoryNotice } from "./memoryNotices.ts";
import "./memory.css";

/**
 * 回答下方的一行灰色轻提示（§7.1）。做题时保持专注：只说「记忆已更新」，
 * 不展开具体内容；想看、改或删，进「管理记忆」。
 */
export default function MemoryNotice({ messageId }: { messageId?: string }) {
  const visible = useMemoryNotice(messageId);
  if (!visible) return null;
  return (
    <p className="msc-memory-notice" role="status">
      {memoryCopy.notice.updated}
      <span className="msc-memory-notice-sep" aria-hidden="true">·</span>
      <Link className="msc-memory-notice-action" to={pathForTab("memory")}>{memoryCopy.notice.manage}</Link>
    </p>
  );
}
