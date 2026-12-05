import Squiggle from "../../src/ui/Squiggle.tsx";
import "../../src/paper-shell.css";
import "../../src/app/navDrawer.css";
import { createRoot } from "react-dom/client";
import { useState, type ComponentType } from "react";
import AppShell from "../../src/app/AppShell.tsx";
import "../../src/fonts.css";
import "../../src/paper.css";
import SolvePage from "../../src/solve/SolvePage.tsx";
import HistorySessionActions from "../../src/history/HistorySessionActions.tsx";
import InlineRename from "../../src/ui/InlineRename.tsx";
import MathText from "../../src/ui/MathText.tsx";
import { installKeyboardViewportSync } from "../../src/pwa/keyboardViewport.ts";
import "katex/dist/katex.min.css";

// Real SolvePage + real conversation scroller with synthetic data. No account or provider call.
const problem = String.raw`设 $f(x)=x^2-2x+3$，求顶点坐标，并说明配方法每一步为什么成立。`;
const messages: Record<string, unknown>[] = [{
  role: "user",
  id: "active-layout-question",
  displayText: problem,
}];

for (let index = 1; index <= 20; index += 1) {
  const lead = index === 18 ? "**第 18 轮：粗体首行**"
    : index === 19 ? "### 第 19 轮：标题首行\n\n"
    : index === 20 ? String.raw`第 20 轮：公式 $f(x)=x^2-2x+3$。`
    : `第 ${index} 轮：`;
  messages.push({
    role: "assistant",
    displayText: `${lead}先说说你打算怎样处理这一项。这里放一段足够长的合成对话，让真实 conversation scroller 产生可测的溢出。`,
  });
  messages.push({
    role: "user",
    id: `active-layout-answer-${index}`,
    revision: `r${index}`,
    displayText: `我先把平方项和一次项整理在一起，再核对常数项。第 ${index} 轮的回答用于验证历史滚动位置不会被键盘视口改变。`,
  });
}

messages.push({
  role: "assistant",
  displayText: "现在请你自己说出顶点坐标，并解释最后一步。",
});

const paperMessages = [
 { role: "user", id: "msg-1790200000000-paper-question", displayText: problem },
 { role: "assistant", id: "msg-1790200000000-paper-prompt-1", displayText: "先别急着算。哪种写法能让你一眼看出顶点？" },
 { role: "user", id: "msg-1790200000000-paper-answer-1", displayText: "顶点式！$y=a(x-h)^2+k$" },
 { role: "assistant", id: "msg-1790200000000-paper-prompt-2", displayText: "对。那 $x^2-2x$ 想补成完全平方，得加上多少？", evaluation: { schemaVersion: 1, source: "ai", targetMessageId: "msg-1790200000000-paper-answer-1", verdict: "got_it" } },
 { role: "user", id: "msg-1790200000000-paper-answer-2", displayText: "加 1，就变成 $(x-1)^2+3$ 了？" },
 { role: "assistant", id: "msg-1790200000000-paper-prompt-3", displayText: "加了 1，还要减回 1，式子的值才不变。现在可以写成什么？", evaluation: { schemaVersion: 1, source: "ai", targetMessageId: "msg-1790200000000-paper-answer-2", verdict: "stuck", stuckPoint: "加上的数，还要再减回去", slipKind: "misconception" } },
];
const noop = () => {};
const Page = SolvePage as unknown as ComponentType<Record<string, unknown>>;

function Harness() {
  const short = new URLSearchParams(location.search).get("view") === "paper" || new URLSearchParams(location.search).get("view") === "end";
  const home = new URLSearchParams(location.search).get("view") === "home";
  const [problemInput, setProblemInput] = useState(home ? "" : problem);
  const [chatInput, setChatInput] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState("数学 · 做题助手");
  const theme = new URLSearchParams(location.search).get("theme") === "night" ? "night" : "day";
  return (
    <AppShell tab="solve" theme={theme} entitlement hasFeature={() => true} onTabChange={noop} onDismissStopConfirm={noop} reviewDueCount={3} pageClassName="msc-page msc-page-session" headerControls={<div className="msc-subject-row"><button type="button" className="msc-subject-pill active">数学<Squiggle width={42}/></button><button type="button" className="msc-subject-pill">物理</button><button type="button" className="msc-subject-pill">生物</button></div>}>
          <Page {...{
            theme,
            SUBJECTS: { math: { label: "数学" } },
            solveSubject: "math",
            activeEntryId: null,
            conversation: home ? [] : short ? paperMessages : messages,
            reviewDueCount: 3,
            lastStoppedSession: { session: { id: "paper-last", messages: paperMessages, activeDurationMs: 720000 }, title: "二次函数 · 第 3 问", certainty: "resume", relativeTime: "刚刚", stoppedAt: "" },
            onLastStoppedAction: noop,
            onToggleSelfClaim: noop,
            activeDurationMs: 720000,
            sessionCompleted: new URLSearchParams(location.search).get("view") === "end",
            completionPending: false,
            completionError: "",
            problemText: problemInput,
            problemImages: [],
            chatImages: [],
            entries: [],
            MathText,
            VoiceInputButton: () => <button type="button" aria-label="语音">语音</button>,
            canUploadImages: true,
            maxImagesThisTurn: 4,
            hasFeature: () => true,
            entitlement: {},
            handleTabChange: noop,
            setProblemText: setProblemInput,
            setProblemImages: noop,
            setChatImages: noop,
            chatInput,
            setChatInput,
            runTurn: noop,
            onStopGenerating: noop,
            onOpenExplain: noop,
            resetSolve: noop,
            setLocalStorageError: noop,
            setLastSavedEntryId: noop,
            setSavingEntry: noop,
            addEntry: async () => "active-layout-entry",
            setSavedMsg: noop,
            savingEntry: false,
            savedMsg: "",
            lastSavedEntryId: null,
            UNCLASSIFIED_TOPIC: "未分类",
            UNFILLED_REASON: "未填写",
            LocalStudyStorageError: Error,
            setClassificationEditorEntryId: noop,
            classificationEditorEntryId: null,
            chaptersFor: () => [],
            addCustomChapter: noop,
            saveClassification: noop,
            ClassificationEditor: () => null,
            greeting: "开始做题",
            UsageBlockedNotice: () => null,
            activeSolveSource: "manual",
            aiBusy: false,
            solveThinkingPhase: "reasoning",
            apiError: "",
            apiErrorRefunded: false,
            retryContext: null,
            retryAssistantReply: noop,
            onFinishRedoReview: noop,
            batchCheck: null,
            batchCheckBusy: false,
            batchCheckThinkingPhase: "preparing",
            batchCheckSubmitting: false,
            batchCheckError: "",
            batchCheckErrorRetryable: false,
            batchCheckErrorRefunded: false,
            batchCheckFeedbackGiven: false,
            handleBatchCheck: noop,
            handleBatchIssueSelect: noop,
            handleBatchCheckFeedback: noop,
            clearBatchCheck: noop,
            pendingQuestions: null,
            selectedQuestionIds: [],
            questionDoneIds: [],
            batchDoneIssueIds: [],
            onToggleSessionCompleted: noop,
            sessionActions: renaming ? <div className="msc-session-menu-rename">
              <InlineRename value={title} editing preventFocusScroll ariaLabel="历史记录名称"
                onSave={setTitle} onRequestClose={() => setRenaming(false)} />
            </div> : <HistorySessionActions
              title={title}
              linked={false}
              onRename={() => setRenaming(true)}
              onAddToWrongBook={noop}
              onDelete={noop}
              triggerAriaLabel="数学 · 做题助手的更多操作"
            />,
          }} />
    </AppShell>
  );
}

installKeyboardViewportSync();

const root = document.getElementById("root");
if (!root) throw new Error("Missing active session fixture root");
createRoot(root).render(<Harness />);

import "../../src/paper-solve.css";
