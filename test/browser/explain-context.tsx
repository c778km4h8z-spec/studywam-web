import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import ExplainRoute from "../../src/explain/ExplainRoute.tsx";
import {
  createExplainLaunchState,
  resolveExplainContext,
  type ExplainContextTarget,
  type ExplainLaunchState,
  type PreparedExplainContext,
} from "../../src/explain/explainContext.ts";
import MathText from "../../src/ui/MathText.tsx";

const session = {
  id: "session-browser-1",
  subject: "math",
  historyType: "solve",
  problem: "求 $f(x)=x^2$ 的导数",
  messages: [
    { id: "msg-1700000000000-opener", role: "user", displayText: "求 $f(x)=x^2$ 的导数" },
    { id: "msg-1700000000001-question", role: "assistant", displayText: "先说说你会用什么规则。" },
    { id: "msg-1700000000002-answer", role: "user", displayText: "我先用幂函数法则，导数是 $2x$。" },
    { id: "msg-1700000000003-feedback", role: "assistant", displayText: "这一步方向正确。" },
  ],
  updatedAt: "2026-09-14T00:00:00.000Z",
};
const entry = {
  id: "entry-browser-1",
  subject: "math",
  problem: session.problem,
  historySessionId: session.id,
  stuckPoint: { text: "卡在确认幂函数法则", source: "student", confirmed: true },
  updatedAt: "2026-09-14T00:00:00.000Z",
};
const card = {
  id: "card-browser-1",
  subject: "数学",
  front: "什么是幂函数求导？",
  back: "$x^n$ 的导数是 $nx^{n-1}$。",
  updatedAt: "2026-09-14T00:00:00.000Z",
};

const cases: Array<{ id: string; label: string; target: ExplainContextTarget; state: ExplainLaunchState }> = [
  {
    id: "session",
    label: "会话结束页入口",
    target: { kind: "session", id: session.id },
    state: createExplainLaunchState({ kind: "session", id: session.id }, {
      origin: "session-end",
      subjectKey: "math",
      problemText: session.problem,
    }),
  },
  {
    id: "review",
    label: "复习项入口",
    target: { kind: "card", id: card.id },
    state: createExplainLaunchState({ kind: "card", id: card.id }, {
      origin: "review",
      subjectKey: "math",
      problemText: card.front,
    }),
  },
  {
    id: "wrong",
    label: "错题本入口",
    target: { kind: "wrong", id: entry.id },
    state: createExplainLaunchState({ kind: "wrong", id: entry.id }, {
      origin: "wrong-book",
      subjectKey: "math",
      problemText: entry.problem,
    }),
  },
];

function Harness() {
  const [selected, setSelected] = useState(cases[0]);
  const [context, setContext] = useState<PreparedExplainContext | null>(null);
  const [showAnnotations, setShowAnnotations] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void resolveExplainContext({
      target: selected.target,
      launchState: selected.state,
      wrongEntries: [entry],
      flashcards: [card],
      historySessions: [session],
    }).then((resolved) => {
      if (!cancelled) setContext(resolved);
    });
    return () => { cancelled = true; };
  }, [selected]);

  const props = {
    SUBJECTS: { math: { label: "数学" } },
    subject: context?.subjectKey || "math",
    usageCheckError: "",
    usageBlocked: false,
    entitlement: { accessMode: "site_free", reason: null },
    handleTabChange: () => {},
    explainProblem: context?.problemText || "",
    setExplainProblem: () => {},
    explainBusy: false,
    canUploadImages: true,
    explainImages: [],
    maxImagesThisTurn: 4,
    setExplainImages: () => {},
    explainImgError: "",
    explainText: context?.studentExplanation || "",
    setExplainText: () => {},
    explainError: "",
    explainErrorRefunded: false,
    explainRetryable: false,
    explainFeedback: showAnnotations
      ? JSON.stringify({ verdict: "公式方向正确", correct: ["选择了幂函数法则"], missed: [], next: "补充定义", score: { earned: 3, total: 4 } })
      : "",
    explainMessages: [],
    explainAnnotations: showAnnotations ? [{
      schemaVersion: 1,
      annotationId: "annotation-browser-1",
      sessionId: "session-browser-1",
      explanationMessageId: "msg-1700000000002-answer",
      revisionId: "revision-browser-1",
      quote: "幂函数法则",
      start: 3,
      end: 3 + "幂函数法则".length,
      comment: "这里选择的规则与题目匹配。",
      kind: "strength",
      source: "ai",
    }] : [],
    explainRevisionHistory: showAnnotations ? [{
      schemaVersion: 1,
      id: "revision-browser-1",
      explanationMessageId: "msg-1700000000002-answer",
      text: "我先用幂函数法则，导数是 $2x$。",
      feedback: "公式方向正确",
      annotations: [],
      createdAt: "2026-09-14T00:00:00.000Z",
    }] : [],
    onBeginExplainRevision: () => {},
    explainContext: context,
    explainFollowUpInput: "",
    setExplainFollowUpInput: () => {},
    explainSessionCompleted: false,
    UsageBlockedNotice: () => <div>用量已用完</div>,
    VoiceInputButton: () => <button type="button">语音</button>,
    MathText,
    actions: {
      check: () => {},
      stop: () => {},
      followUp: () => {},
      toggleSessionCompleted: () => {},
      selectImages: () => {},
      saveMissedPoint: async () => true,
    },
  };

  return (
    <>
      <nav aria-label="上下文入口测试">
        {cases.map((item) => (
          <button
            key={item.id}
            type="button"
            data-case={item.id}
            aria-pressed={selected.id === item.id}
            onClick={() => setSelected(item)}
          >
            {item.label}
          </button>
        ))}
        <button type="button" data-case="annotations" onClick={() => setShowAnnotations(true)}>
          显示批注
        </button>
      </nav>
      <ExplainRoute {...props} />
    </>
  );
}

document.querySelector(".msc-app")?.setAttribute("data-theme", new URLSearchParams(location.search).get("theme") || "day");
const mount = document.querySelector("#mount");
if (!mount) throw new Error("缺少上下文讲题验收挂载点");
createRoot(mount).render(<Harness />);
