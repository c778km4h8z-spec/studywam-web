import { useState, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import SolvePage from "../../src/solve/SolvePage.tsx";
import HistorySessionActions from "../../src/history/HistorySessionActions.tsx";
import MathText from "../../src/ui/MathText.tsx";
import "katex/dist/katex.min.css";

// Real SolvePage, synthetic conversation and action adapters. No account data or AI calls.
const problem = String.raw`设 $X=\begin{pmatrix}2&0&0\\-1&0&-1\\1&0&1\end{pmatrix}$，求 $X^n$，解释第二行负号的来源。`;
const messages: Record<string, unknown>[] = [{ role: "user", id: "msg-1700000000000-question", displayText: problem }];
for (let index = 1; index <= 18; index += 1) {
  messages.push({ role: "assistant", displayText: `第 ${index} 次提问：你准备怎样验证？` });
  messages.push({ role: "user", id: `msg-1700000000000-a${index}`, revision: `r${index}`, displayText: `我先计算第 ${index} 个矩阵乘积，再核对每个元素。` });
  messages.push({
    role: "assistant", displayText: "再检查负号。",
    evaluation: { schemaVersion: 1, source: "ai", targetMessageId: `msg-1700000000000-a${index}`, targetRevision: `r${index}`,
      verdict: index % 3 === 0 ? "stuck" : "got_it", stuckPoint: index % 3 === 0 ? "矩阵第二行的 $-(2^n-1)$ 为什么带负号" : undefined },
  });
}
const noop = () => {};
const Page = SolvePage as unknown as ComponentType<Record<string, unknown>>;

function Harness() {
  const [completed, setCompleted] = useState(true);
  const [conversation, setConversation] = useState(messages);
  const [savedMsg, setSavedMsg] = useState("");
  const [savingEntry, setSavingEntry] = useState(false);
  const [lastSavedEntryId, setLastSavedEntryId] = useState<string | null>(null);
  const [chatInput, setChatInput] = useState("");
  const [error, setError] = useState("");
  const [failure, setFailure] = useState(false);
  const theme = new URLSearchParams(location.search).get("theme") === "night" ? "night" : "day";
  return <div className="msc-app" data-theme={theme}>
    <div className="msc-main-column">
      <header className="msc-header">
        <span>W06 合成数据 · 18 轮</span>
        <label><input type="checkbox" checked={failure} onChange={(event) => setFailure(event.target.checked)} />模拟完成状态保存失败</label>
      </header>
      <main className="msc-page msc-page-session">
        <Page {...{
          theme, SUBJECTS: { math: { label: "数学" } }, solveSubject: "math", activeEntryId: null,
          sessionActions: <HistorySessionActions
            title="合成会话"
            linked={false}
            onRename={noop}
            onDelete={noop}
            triggerAriaLabel="本题操作"
          />,
          conversation, sessionId: "fixture-s5", sessionCompleted: completed, completionError: error,
          onToggleSessionCompleted: () => { if (failure) setError("本题状态没有保存成功，请再试一次；对话仍然保留。"); else { setCompleted(!completed); setError(""); } },
          problemText: problem, problemImages: [], chatImages: [], entries: [],
          MathText, VoiceInputButton: () => <button type="button">语音</button>,
          canUploadImages: true, maxImagesThisTurn: 4, hasFeature: () => true,
          entitlement: {}, handleTabChange: noop, setProblemText: noop, setProblemImages: noop,
          setChatImages: noop, chatInput, setChatInput, runTurn: noop, onStopGenerating: noop,
          resetSolve: () => { setConversation([]); setCompleted(false); },
          setLocalStorageError: noop, setLastSavedEntryId, setSavingEntry,
          addEntry: async () => "saved-fixture", setSavedMsg, savingEntry, savedMsg, lastSavedEntryId,
          UNCLASSIFIED_TOPIC: "未分类", UNFILLED_REASON: "未填写", LocalStudyStorageError: Error,
          setClassificationEditorEntryId: noop, chaptersFor: () => [], ClassificationEditor: () => null,
          greeting: "下一道题", UsageBlockedNotice: () => null,
          handleBatchCheck: noop, clearBatchCheck: noop,
        }} />
      </main>
    </div>
  </div>;
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(<Harness />);
