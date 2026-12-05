import { useEffect, useState } from "react";
import { conversationCopy as cc } from "../copy/conversation.ts";
import { thinkingSeconds } from "../solve/thinkingProgress.ts";

/**
 * 短词（或老师的状态句）后面的计时：从服务端通知模型开始思考的那一刻起，超过 minSeconds 才出现。
 * 秒数每秒刷新，对读屏隐藏；读屏只朗读一次固定的「正在思考」，不会每秒打断。
 */
export default function ThinkingElapsed({ startedAt, minSeconds = 0 }: { startedAt: number; minSeconds?: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const seconds = thinkingSeconds(now - startedAt);
  if (seconds < minSeconds) return null;
  return (
    <span className="msc-status-elapsed" aria-hidden="true">
      {cc.thinkingElapsed(seconds)}
    </span>
  );
}
