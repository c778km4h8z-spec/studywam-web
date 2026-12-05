import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { window } from "./support-dom.ts";
import { HISTORY_TITLE_INSTRUCTION, APP_NOTE_OPEN, markLegacyAppInstructions } from "../shared/appNote.ts";
import { getStudySystemPrompt } from "../cloudflare/compat/_lib/study-prompts.js";

Object.defineProperty(globalThis, "localStorage", { value: window.localStorage, configurable: true });

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "silent" });
const { default: SolvePage } = await vite.ssrLoadModule("/src/solve/SolvePage.tsx");
const { default: WorkingLineTranscript } = await vite.ssrLoadModule("/src/ui/WorkingLineTranscript.tsx");
const { AnnotatedSource } = await vite.ssrLoadModule("/src/explain/AnnotationParts.tsx");
const { conversationFollowTop } = await vite.ssrLoadModule("/src/ui/conversationScroll.ts");
const { shellCopy } = await vite.ssrLoadModule("/src/copy/shell.ts");
const { solvePageCopy } = await vite.ssrLoadModule("/src/copy/solvePage.ts");
const { paperSolveCopy } = await vite.ssrLoadModule("/src/copy/paperSolve.ts");
const { conversationCopy } = await vite.ssrLoadModule("/src/copy/conversation.ts");
const { studentPlanCopy } = await vite.ssrLoadModule("/src/copy/studentPlan.ts");
const { ROUTE_CONFIG } = await vite.ssrLoadModule("/src/app/routeConfig.ts");
const { HAND_ICON_PATHS, TAB_HAND_ICONS } = await vite.ssrLoadModule("/src/ui/handIconPaths.ts");
test.after(() => vite.close());

const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);
const noop = () => {};

test("history title: names what the student asked, not the result of the answer", () => {
  assert.match(HISTORY_TITLE_INSTRUCTION, /概括学生想学或想问的内容/);
  assert.match(HISTORY_TITLE_INSTRUCTION, /不要写这次回答的结果、状态、能不能做或报错/);
  assert.match(HISTORY_TITLE_INSTRUCTION, /不超过 10 个字/);
  assert.match(HISTORY_TITLE_INSTRUCTION, /标题：/);
  for (const [subject, mode] of [["math", "solve"], ["general", "chat"], ["general", "solve"]]) {
    const prompt = getStudySystemPrompt(subject, mode) as string;
    assert.match(prompt, /标题概括学生想学或想问的内容（题目、话题），不写这次回答的结果、状态、能不能做或报错，不超过 10 个字/);
    assert.match(prompt, /其他轮次不输出标题行/);
  }
});

test("history title: the old instruction stored in earlier messages is still wrapped as an app note", () => {
  const previous = "回复末尾请另起一行，严格按“标题：内容”格式输出一个不超过 10 个字的历史标题（例如：标题：二次函数求根），标题行必须是最后一行，不要添加其他内容。";
  const wrapped = markLegacyAppInstructions(`我的题目\n\n${previous}`);
  assert.ok(wrapped.includes(APP_NOTE_OPEN), "旧句子仍被补包成应用附注");
  assert.equal(markLegacyAppInstructions(wrapped), wrapped, "重复调用结果不变");
  assert.ok(markLegacyAppInstructions(`题\n\n${HISTORY_TITLE_INSTRUCTION}`).includes(APP_NOTE_OPEN));
});

test("chat only lets the first turn name the history entry", () => {
  const source = read("../src/chat/useChatThread.ts");
  assert.match(source, /if \(reply\.title && sessionRef\.current && base\.filter\(\(message\) => message\.role === "user"\)\.length === 1\)/);
  assert.doesNotMatch(source, /if \(reply\.title && sessionRef\.current\) sessionRef\.current\.title/);
});

test("the first nav item is the teacher with its own icon, and new chat replaces new problem", () => {
  const solve = ROUTE_CONFIG.find((route: { tab: string }) => route.tab === "solve");
  assert.equal(solve.icon, "teacher");
  assert.notEqual(TAB_HAND_ICONS.teacher, TAB_HAND_ICONS.solve);
  assert.ok(HAND_ICON_PATHS[TAB_HAND_ICONS.teacher].length >= 4, "头、两个镜片、肩");
  assert.equal(shellCopy.newProblem, "换个话题"); // C2（T5）：原“新对话”改为“换个话题”
  assert.doesNotMatch(shellCopy.newProblemFailed, /新题/);
  const zh = read("../src/copy/shell.ts");
  assert.match(zh, /newProblem: "New topic"/);
});

test("the teacher header has no teacher / teammates switch; it keeps the byline and names only a real subject (F20 H7)", () => {
  const props = {
    SUBJECTS: { math: { label: "数学" } }, solveSubject: "math", onToggleSessionCompleted: noop, entitlement: {}, handleTabChange: noop,
    problemImages: [], maxImagesThisTurn: 4, handleImageSelect: noop, setProblemImages: noop,
    problemText: "", setProblemText: noop, aiBusy: false, runTurn: noop, onStopGenerating: noop,
    chatImages: [], handleChatImageSelect: noop, setChatImages: noop, chatInput: "", setChatInput: noop,
    onFinishRedoReview: async () => ({ ok: true }), onLastStoppedAction: noop, resetSolve: noop,
    hasFeature: () => true, setLocalStorageError: noop, setLastSavedEntryId: noop, setSavingEntry: noop,
    addEntry: async () => null, UNCLASSIFIED_TOPIC: "unclassified", UNFILLED_REASON: "unfilled", setSavedMsg: noop,
    entries: [], LocalStudyStorageError: Error, UsageBlockedNotice: () => null, MathText, VoiceInputButton: () => null,
    greeting: "Ready", onSelectHomeworkIssue: noop, onSelectPendingQuestion: noop,
    questionDoneIds: [], onBackToQuestionList: noop, onViewFullRedoConversation: noop,
    conversation: [{ id: "u1", role: "user", displayText: "题", apiContent: "题" }],
  };
  const header = (html: string) => html.match(/<header class="msc-session-header">[\s\S]*?<\/header>/)![0];
  const alone = header(renderToStaticMarkup(React.createElement(SolvePage, props)));
  assert.match(alone, /msc-teacher-byline/, "老师署名始终在顶栏");
  assert.match(alone, /msc-session-title[\s\S]*数学/, "具体学科照旧显示");
  assert.doesNotMatch(alone, /solve-channel|msc-solve-channels/, "老师 | 队友 切换已去掉");
  // 旧的队友面板 props 即使还有人传，也不再出现切换或队友一栏。
  const legacy = renderToStaticMarkup(React.createElement(SolvePage, { ...props, teammatesPanel: () => React.createElement("div", null, "mates"), teammateNames: ["小林"], teammateIds: ["m1"] }));
  assert.doesNotMatch(legacy, /solve-channel|msc-solve-teammates|>mates</);
  assert.match(header(legacy), /msc-teacher-byline/);
  // 会话学科是 general（「其他」）时顶栏不写学科名。
  const general = header(renderToStaticMarkup(React.createElement(SolvePage, { ...props, SUBJECTS: { general: { label: "其他" } }, solveSubject: "general" })));
  assert.doesNotMatch(general, /其他|msc-session-title/);
  assert.match(general, /msc-teacher-byline/);
});

test("a new reply is aligned to its own first line, and chat reads student first", () => {
  assert.equal(conversationFollowTop(900, null), 900, "没有最新回复：贴底");
  assert.equal(conversationFollowTop(900, 300), 292, "回复开头在可视区上方：停在开头，留 8px");
  assert.equal(conversationFollowTop(100, 300), 100, "回复不够高：照旧贴底");
  assert.equal(conversationFollowTop(900, 3), 0);
  const messages = [
    { id: "u", role: "user", displayText: "今天有点累，想随便聊聊学习计划" },
    { id: "a", role: "assistant", displayText: "可以呀，说说看" },
  ];
  const chat = renderToStaticMarkup(React.createElement(WorkingLineTranscript, { mode: "chat", MathText, messages }));
  assert.ok(chat.indexOf('class="msc-line-answer is-chat"') < chat.indexOf('class="msc-line-reply"'), "聊天：学生在上，老师在下");
  assert.match(chat, /data-reply-start=""[^>]*>[\s\S]*可以呀/, "最后一轮的老师回复带开头标记");
  assert.ok(chat.indexOf("data-reply-start") > chat.indexOf('class="msc-line-answer is-chat"'));
  const solve = renderToStaticMarkup(React.createElement(WorkingLineTranscript, {
    mode: "solve", MathText,
    messages: [
      { id: "p", role: "user", displayText: "题目：解方程" },
      { id: "q", role: "assistant", displayText: "先看哪一步？" },
      { id: "r", role: "user", displayText: "移项" },
    ],
  }));
  assert.ok(solve.indexOf('class="msc-line-question"') < solve.indexOf('class="msc-line-answer"'), "做题：老师的提问在前，学生的回答在后");
  const solveOpen = renderToStaticMarkup(React.createElement(WorkingLineTranscript, {
    mode: "solve", MathText,
    messages: [{ id: "p", role: "user", displayText: "题目" }, { id: "q", role: "assistant", displayText: "先看哪一步？" }],
  }));
  assert.match(solveOpen, /data-reply-start=""/);
  assert.doesNotMatch(solve, /data-reply-start/, "最后一轮是学生的回答时不对齐");
  const scroll = read("../src/ui/ConversationScroll.tsx");
  assert.match(scroll, /conversationFollowTop/);
  assert.match(scroll, /setScrollTop\(element, element\.scrollHeight\)/, "「回到最新」仍然去真正的底部");
});

test("the line under the input is gone: no round count, no saved status; the save entry stays in the menu", () => {
  assert.equal((solvePageCopy as Record<string, unknown>).notSaved, undefined);
  assert.equal((solvePageCopy as Record<string, unknown>).answeredStatus, undefined);
  assert.doesNotMatch(read("../src/solve/SolvePage.tsx"), /msc-session-meta-row|answeredStatus|notSaved/);
  assert.match(read("../src/solve/SolvePage.tsx"), /data-session-menu-action="save-wrong-book"/, "「存进书本」仍在右上角菜单里");
  const chat = read("../src/chat/ChatPage.tsx");
  assert.doesNotMatch(chat, /chatRound/);
  assert.match(chat, /msc-session-meta-row[\s\S]*?thread\.reset[\s\S]*?cc\.newChat/, "聊天页只剩「新对话」按钮");
  assert.equal((conversationCopy as Record<string, unknown>).chatRound, undefined);
  assert.doesNotMatch(solvePageCopy.title("数学", false), /助手/);
  assert.equal(solvePageCopy.title("数学", false), "数学");
  assert.equal(solvePageCopy.title("数学", true), "数学 · 重做错题");
  const source = read("../src/copy/solvePage.ts");
  assert.doesNotMatch(source, /notSaved|answeredStatus/);
  assert.match(source, /Redo a mistake` : subject/);
});

test("session facts are said once: the title and the sidebar drop rounds and time, and the wording is not stitched", () => {
  assert.equal(paperSolveCopy.activeMeta, undefined);
  assert.equal(paperSolveCopy.sessionMeta(2, "不到 1 分钟"), "聊了 2 轮 · 不到 1 分钟");
  assert.doesNotMatch(read("../src/copy/solveSession.ts"), /不足 1 分钟/);
  assert.doesNotMatch(read("../src/copy/paperSolve.ts"), /about \$\{duration\}|约 \$\{duration\}/);
  assert.equal((shellCopy as Record<string, unknown>).chatAwaiting, undefined);
  assert.equal((shellCopy as Record<string, unknown>).problemProgress, undefined);
  assert.equal((shellCopy as Record<string, unknown>).sessionTitle, undefined);
  assert.doesNotMatch(read("../src/app/AppShell.tsx"), /SidebarSession|sidebar-session/);
  assert.equal(existsSync(new URL("../src/app/runtime/sidebarSession.ts", import.meta.url)), false);
  assert.equal((paperSolveCopy as Record<string, unknown>).steps, undefined);
  assert.doesNotMatch(read("../src/solve/PaperSolveSidebar.tsx"), /paper-step-list/);
});

test("study plan read failures use one short line of our own wording", () => {
  assert.equal(studentPlanCopy.unavailable, "学习计划暂时没读到");
  assert.match(read("../src/copy/studentPlan.ts"), /unavailable: "Your study plan didn't load"/);
  assert.match(read("../src/studentPlan/useStudentPlan.ts"), /error: copy\.unavailable/);
});

test("annotation numbers hug the end of the marked text and the underline covers the punctuation", () => {
  const annotation = { annotationId: "a1", quote: "因为x大于0", start: 0, end: 6, comment: "这里要说明理由", kind: "correction" };
  const html = renderToStaticMarkup(React.createElement(AnnotatedSource, { sourceText: "因为x大于0，所以成立", annotations: [annotation], activeId: "", onSelect: noop, MathText }));
  const mark = html.match(/<span class="msc-explain-annotation-mark[^"]*">([\s\S]*?)<\/span>(?:<span>|$)/);
  assert.ok(mark, html);
  assert.match(html, /，[\s\S]*<button[^>]*explain-source-annotation-a1/, "编号在标点之后");
  assert.ok(html.indexOf("，") < html.indexOf("<button"));
  const css = read("../src/explain/explainCheckedMessage.css");
  assert.match(css, /text-decoration-skip-ink: none/);
  const marker = css.match(/\.msc-explain-checked \.msc-explain-annotation-marker \{[\s\S]*?\}/)![0];
  assert.doesNotMatch(marker, /var\(--tap\)/, "编号不再按 46px 触控区撑开行距");
  assert.match(marker, /vertical-align: baseline/);
});

test("the two composer switches share one look, and the jump button no longer floats over text on a phone", () => {
  const search = read("../src/search/search.css");
  const toggle = search.match(/\.msc-search-toggle \{[\s\S]*?\}/)![0];
  assert.match(toggle, /border: 1px solid transparent/);
  assert.match(toggle, /border-radius: var\(--radius-hand\)/);
  assert.match(toggle, /color: var\(--ink-soft\)/);
  assert.match(search, /\.msc-search-toggle\.is-on \{ border: 1\.5px solid var\(--ink\)/);
  const polish = read("../src/paper-polish.css");
  assert.match(polish, /\.msc-thinking-toggle \{ border-color: transparent; border-radius: var\(--radius-hand\)/);
  const theme = read("../src/msc-theme.css");
  assert.match(theme, /\.msc-conversation-viewport > \.msc-jump-to-latest \{\s*position: static;/);
});

test("one-to-one pages write the teacher's name once, at the top; group bubbles keep names", () => {
  const messages = [
    { id: "p", role: "user", displayText: "题目：解方程" },
    { id: "q", role: "assistant", displayText: "先看哪一步？" },
    { id: "r", role: "user", displayText: "移项" },
    { id: "s", role: "assistant", displayText: "移项后符号变了吗？" },
    { id: "t", role: "user", displayText: "变了" },
    { id: "v", role: "assistant", displayText: "对。" },
  ];
  for (const mode of ["solve", "chat", "explain"]) {
    const html = renderToStaticMarkup(React.createElement(WorkingLineTranscript, { mode, MathText, messages }));
    assert.doesNotMatch(html, /msc-teacher-byline|msc-teacher-thinking/, `${mode}: 每段回复前不写老师的名字`);
  }
  for (const gone of ["src/teacher/teacherWaiting.ts", "src/copy/teacherByline.ts"]) {
    assert.equal(existsSync(new URL(`../${gone}`, import.meta.url)), false, `${gone} 没人用了，已删`);
  }
  assert.doesNotMatch(read("../src/teacher/TeacherByline.tsx"), /TeacherThinkingLine/);
  assert.doesNotMatch(read("../src/teacher/teacherByline.css"), /msc-teacher-thinking/);
  assert.doesNotMatch(read("../src/ui/WorkingLineTranscript.tsx"), /TeacherByline|assistantReplyStarted/);
  // 多人场景的气泡仍然写名字。
  assert.match(read("../src/teammates/TeammateChat.tsx"), /SpeakerBadge/);
  assert.match(read("../src/multiplayer/RoomView.tsx"), /SpeakerBadge id="teacher" name=\{room\.teacher\.name\}/);
  assert.match(read("../src/teacher/TeacherDueReviewPrompt.tsx"), /<TeacherByline size="small" \/>/);
});

test("header identity sits on one centre line, and the chat line keeps its node clear of the boxes", () => {
  const paper = read("../src/paper-solve.css");
  assert.match(paper, /\.paper-solve-page \.msc-session-header-start \{ align-items: center; \}/);
  assert.match(paper, /\.msc-working-line\.is-chat, \.msc-working-line\.is-explain \{ --node: 16px; \}/, "节点图形 16px，脊线按 16px 算");
  assert.match(paper, /\.msc-working-line\.is-chat \.msc-line-body, \.msc-working-line\.is-explain \.msc-line-body \{ padding-left: 10px; \}/, "学生框和老师回复同一个左边缘，离圆圈 10px");
  const byline = read("../src/teacher/teacherByline.css");
  assert.match(byline, /\.msc-session-header-start > \.msc-session-title \{ display: flex; align-items: center;/);
  assert.match(byline, /\.msc-session-header \.msc-teacher-byline \{ font-size: 16px; line-height: 1\.2; \}/);
  assert.match(byline, /\.msc-session-title > \.msc-label \{ font-size: 18px; line-height: 1\.2; \}/);
  assert.match(byline, /\.msc-session-identity \{[^}]*align-items: center/);
});
