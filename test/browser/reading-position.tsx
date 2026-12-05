/**
 * W01 阅读位置验收（真浏览器）
 *
 * 契约：docs/studywam-v2/CAPABILITY_ACCEPTANCE.md §3.1
 *   · 真浏览器、真滚动容器、真点击
 *   · 漂移 ≤ 2 CSS px
 *   · 必须记录实测数值
 *
 * 这个页面只挂真实的 ConversationScroll + WorkingLineTranscript，
 * 不加任何替身：测的就是产品代码本身的滚动行为。
 *
 * `contentKey` **故意传固定值**：这样"新内容到达时自动跟随"就只能靠
 * ConversationScroll 自己观测内容高度，不能靠调用方换 key。
 * 传一个每次都变的 key 会把这条路盖住 —— 一旦有调用方传固定 key，
 * 就会静默地不跟随，读者看不到新轮次。
 */
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import ConversationScroll from "../../src/ui/ConversationScroll.tsx";
import WorkingLineTranscript from "../../src/ui/WorkingLineTranscript.tsx";
import MathText from "../../src/ui/MathText.tsx";
import "../../src/msc-theme.css";
import "../../src/theme.css";
import "./reading-position.css";

type Msg = { role: "user" | "assistant"; displayText: string };

const TURN_COUNT = 16;

const LONG = "这是第一轮里学生写的很长的一段推理，用来把内容撑出滚动条，并且要足够长，"
  + "长到它自己就超过一屏，这样展开折叠区的时候视口里的那一行必须停在原处，"
  + "不能因为内容在它下方长出来就被推走。";

function turn(index: number): Msg[] {
  return [
    { role: "assistant", displayText: `第 ${index} 轮：你觉得这一步为什么可以这样变形？说说你的理由。` },
    { role: "user", displayText: index === 1 ? LONG : `第 ${index} 轮的学生回答，简单写几句。` },
  ];
}

function initial(): Msg[] {
  const messages: Msg[] = [
    { role: "user", displayText: "题目：解方程 2x + 3 = 11，并说明每一步的依据。" },
  ];
  for (let i = 1; i <= TURN_COUNT; i += 1) messages.push(...turn(i));
  messages.push({
    role: "assistant",
    displayText: `第 ${TURN_COUNT + 1} 轮：那如果换成 2x - 3 = 11 呢？（这一轮在等你）`,
  });
  return messages;
}

function Harness() {
  const [messages, setMessages] = useState<Msg[]>(initial);

  (window as any).__appendTurn = () => {
    setMessages((current) => {
      const next = [...current];
      const count = Math.floor(next.length / 2) + 3;
      next.push(...turn(count));
      next.push({
        role: "assistant",
        displayText: `第 ${count + 1} 轮：再想一想，如果系数是分数呢？（这一轮在等你）`,
      });
      return next;
    });
  };

  return (
    <ConversationScroll contentKey="w01-fixed" className="msc-solve-scroll">
      <WorkingLineTranscript
        messages={messages}
        sessionId="w01"
        mode="solve"
        MathText={MathText}
        awaitingLabel="正在等你 · 不着急"
      />
    </ConversationScroll>
  );
}

const mountPoint = document.getElementById("mount") as HTMLElement;
createRoot(mountPoint).render(<Harness />);

// 「追加一轮」按钮：点它就是真实的新消息到达
document.getElementById("append")?.addEventListener("click", () => (window as any).__appendTurn?.());
