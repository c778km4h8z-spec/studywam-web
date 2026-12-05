import { createRoot } from "react-dom/client";
import { useState } from "react";
import AppShell from "../../src/app/AppShell.tsx";
import ExplainPage from "../../src/explain/ExplainPage.tsx";
import MathText from "../../src/ui/MathText.tsx";
import { validateAnnotationCandidates } from "../../src/explain/annotationModel.ts";
import { previousExplainNodes } from "../../src/explain/comparison.ts";
import { applySupplementFeedback } from "../../src/explain/supplement.ts";
import "../../src/fonts.css";
import "../../src/paper.css";
import "../../src/paper-shell.css";
import "../../src/app/navDrawer.css";
import "../../src/explain/paperExplain.css";
const noop = () => {};
const source = "题目要求最小值，我先想到用顶点式。把 $x^2-4x+1$ 配方，加4变成 $(x-2)^2$，所以 $f(x)=(x-2)^2+1$，最小值是1。";
const quote1 = "我先想到用顶点式";
const quote2 = "$f(x)=(x-2)^2+1$";
const candidates = [{ quote: quote1, start: source.indexOf(quote1), end: source.indexOf(quote1)+quote1.length, comment: "先想到用顶点式找最小值，这个方向很对。", kind: "strength" }, { quote: quote2, start: source.indexOf(quote2), end: source.indexOf(quote2)+quote2.length, comment: "加了4之后没有再减4，式子变了。应该是 $(x-2)^2-3$，最小值是 $-3$。", kind: "correction" }];
const initialAnnotations = validateAnnotationCandidates(candidates, { sourceText: source, sessionId: "example", explanationMessageId: "msg-1790000000000-student", revisionId: "r1" }).annotations;
const old = [
  { role: "user", id: "msg-1790000000000-old-problem", displayText: "求 $f(x)=x^2-4x+1$ 的最小值。" },
  { role: "assistant", id: "msg-1790000000000-old-q1", displayText: "想求最小值，你觉得哪种写法最方便？" },
  { role: "user", id: "msg-1790000000000-old-u1", displayText: "直接代 $x=0$？" },
  { role: "assistant", id: "msg-1790000000000-old-q2", displayText: "一个点只能得到一个值。有没有一种写法能直接看出顶点？", evaluation: { schemaVersion: 1, source: "ai", verdict: "stuck", targetMessageId: "msg-1790000000000-old-u1", stuckPoint: "没有想到顶点式" } },
  { role: "user", id: "msg-1790000000000-old-u2", displayText: "$(x-2)^2$，所以最小值是1？" },
  { role: "assistant", id: "msg-1790000000000-old-q3", displayText: "加了4，是不是还得减4？", evaluation: { schemaVersion: 1, source: "ai", verdict: "stuck", targetMessageId: "msg-1790000000000-old-u2", stuckPoint: "加上的数没减回去" } },
  { role: "user", id: "msg-1790000000000-old-u3", displayText: "哦，是 $(x-2)^2-3$。" },
];
const raw = JSON.stringify({ verdict: "配方法需要保持等式不变。", correct: ["先想到顶点式"], missed: ["加上的数要减回去"], next: "解释为什么要减回4", takeaway: "配方时加上的数要再减回去", annotations: candidates, comparisons: [
  { previousNodeId: old[2].id, currentQuote: quote1, currentStart: candidates[0].start, currentEnd: candidates[0].end, point: "顶点式" },
  { previousNodeId: old[4].id, currentQuote: quote2, currentStart: candidates[1].start, currentEnd: candidates[1].end, point: "配方后没减回去" },
] });
function Harness() {
  const params = new URLSearchParams(location.search);
  const [problem, setProblem] = useState("已知 $f(x)=x^2-4x+1$，求 $f(x)$ 的最小值。");
  const [text, setText] = useState(params.has("draft") ? "" : source);
  const [feedback, setFeedback] = useState(params.has("draft") ? "" : raw);
  const [annotations, setAnnotations] = useState(params.has("draft") ? [] : initialAnnotations);
  const [supplementing, setSupplementing] = useState(false);
  const [supplement, setSupplement] = useState("");
  const [followup, setFollowup] = useState("");
  const linked = params.has("book");
  return <AppShell tab="explain" theme={params.get("theme") === "night" ? "night" : "day"} entitlement hasFeature={() => true} onTabChange={noop} onDismissStopConfirm={noop} reviewDueCount={3} pageClassName="msc-page">
<ExplainPage SUBJECTS={{ math: { label: "数学" } }} subject="math" entitlement={{}} handleTabChange={noop}
      explainProblem={problem} setExplainProblem={setProblem} explainImages={[]} setExplainImages={noop} maxImagesThisTurn={4} handleExplainImageSelect={noop} canUploadImages
      explainText={text} setExplainText={setText} explainFeedback={feedback} explainAnnotations={annotations}
      explainSupplement={supplement} setExplainSupplement={setSupplement} explainSupplementing={supplementing}
      onBeginExplainRevision={() => { setSupplement(""); setSupplementing(true); }}
      handleCheckExplain={() => { if (supplementing) { const result = applySupplementFeedback(JSON.stringify({ updates: [{ annotationId: annotations[1].annotationId, resolved: true, comment: "这次补上了减4，式子的值保持不变。" }] }), feedback, annotations); setFeedback(result.feedback); setAnnotations(result.annotations); setSupplementing(false); } else { setFeedback(raw); setAnnotations(initialAnnotations); } }}
      saveExplainToBook={async () => params.has("saveFail") ? null : "fixture-entry"}
      onNewExplainQuestion={async () => { setProblem(""); setText(""); setFeedback(""); setAnnotations([]); setSupplementing(false); }}
      explainContext={linked ? { target: { kind: "wrong", id: "fixture-entry" }, origin: "wrong-book", subjectKey: "math", problemText: problem, studentExplanation: "", historyReference: "", stuckPoint: "", historySessionId: "old-session", imageIds: [], images: [], source: "local-complete", notice: "", imageNotice: "", bookEntryId: "fixture-entry", bookName: "高一数学", historyMessages: old, historyCreatedAt: "2026-09-12T01:00:00Z", previousNodes: previousExplainNodes(old) } : null}
      explainFollowUpInput={followup} setExplainFollowUpInput={setFollowup} handleExplainFollowUp={noop} onStopExplain={noop} onToggleExplainSessionCompleted={noop}
      UsageBlockedNotice={() => null} VoiceInputButton={() => <button type="button" className="msc-btn msc-btn-ghost">语音</button>} MathText={MathText} />
  </AppShell>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
