import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  applyFailureState,
  completedTurnCount,
  collapsedPreview,
  groupTurns,
  nodeStateFor,
  openTurnOf,
  turnsFromMessages,
  verbatimPrefix,
  EXPANDED_RECENT_TURNS,
  NODE_LABELS,
} from "../src/ui/workingLineModel.ts";

/*
 * V2 Phase 2/3 契约测试
 * docs/studywam-v2/PRODUCT_CONTRACT.md §A（节点状态机）/ §C（Turn 定义）/ §D（长对话折叠）
 *
 * 字段语义（不要再混）：
 *   turn.student            学生在这一轮说的话
 *   turn.assistant          AI 在这一轮说的话
 *   turn.opener             学生先开口、没有对应 AI 那句（做题页的题目）
 *   turn.awaitingStudent    AI 问了、学生还没答 ← 这就是契约里的 open turn
 *   turn.awaitingAssistant  学生说了、AI 还没回 ← 请求进行中 / 刚失败
 */

const user = (displayText: string, extra: Record<string, unknown> = {}) =>
  ({ role: "user", displayText, ...extra });
const assistant = (displayText: string, extra: Record<string, unknown> = {}) =>
  ({ role: "assistant", displayText, ...extra });

/**
 * 15 轮完成 + 第 16 轮正在等学生回答。
 * `[题目, 问1, 答1, …, 问15, 答15, 问16]`
 */
function fifteenCompletedPlusOpen() {
  const messages: unknown[] = [user("求证：BE⊥CF")];
  for (let i = 1; i <= 15; i += 1) {
    messages.push(assistant(`第 ${i} 问`));
    messages.push(user(`第 ${i} 答`));
  }
  messages.push(assistant("第 16 问"));
  return messages;
}

// ── §C：Turn 定义与计数 ────────────────────────────────────────

test("§C completed turn 只统计已经完成问答的轮次，末轮 open 不混入", () => {
  const turns = turnsFromMessages(fifteenCompletedPlusOpen());
  assert.equal(turns.length, 17, "1 个题目 + 15 个完成轮 + 1 个 open");
  assert.equal(completedTurnCount(turns), 15);

  const open = openTurnOf(turns);
  assert.ok(open, "应当有且只有一个 open turn");
  assert.equal(open.assistant?.text, "第 16 问");
  assert.equal(open.student, null, "open turn 的定义是 AI 问了、学生还没答");
  assert.equal(open.awaitingStudent, true);
  assert.equal(turns.filter((turn) => turn.awaitingStudent).length, 1, "open turn 最多一个");
});

test("§C 首次提交的题目是 opener，不是一轮问答", () => {
  const turns = turnsFromMessages([
    user("求证：BE⊥CF"),
    assistant("先看已知条件？"),
    user("AB=AC"),
  ]);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].opener, true);
  assert.equal(turns[0].assistant, null);
  assert.equal(turns[0].student?.text, "求证：BE⊥CF");
  assert.equal(completedTurnCount(turns), 1, "提交题目本身不算一轮");
});

test("§C 不要把单条 message 数量称为轮", () => {
  const messages: unknown[] = [user("题目")];
  for (let i = 1; i <= 15; i += 1) {
    messages.push(assistant(`问 ${i}`));
    messages.push(user(`答 ${i}`));
  }
  const turns = turnsFromMessages(messages);
  assert.equal(messages.length, 31);
  assert.equal(completedTurnCount(turns), 15);
  assert.notEqual(completedTurnCount(turns), messages.length);
});

test("§C 缺字段 / 非数组 / 非法 role 一律降级，不抛错", () => {
  assert.deepEqual(turnsFromMessages(undefined), []);
  assert.deepEqual(turnsFromMessages(null), []);
  assert.deepEqual(turnsFromMessages("不是数组"), []);
  assert.deepEqual(turnsFromMessages([]), []);
  assert.doesNotThrow(() => turnsFromMessages([{}, { role: "system" }, { role: "assistant" }]));
  assert.doesNotThrow(() => turnsFromMessages([{ role: "user" }]));
  assert.equal(completedTurnCount(undefined as unknown as never[]), 0);
  assert.equal(openTurnOf(undefined as unknown as never[]), null);
});

// ── §A：节点状态机 ────────────────────────────────────────────

test("§A 缺证据时一律降级到 ○ open", () => {
  assert.equal(nodeStateFor({ hasStudentMessage: false }), "open");
  assert.equal(nodeStateFor({ hasStudentMessage: true }), "open");
});

test("§A 不得用 correct_answer_clarification 推断 ●", () => {
  // 该标记在服务端只用于"学生刚提交的整道题已经作答正确"，
  // 且明确写着「不用于学生在后续引导中自己答对的情形」。
  // 它挂在 AI 消息上，曾经被误读成下一轮学生回答的依据：
  // 学生答"我不知道"也会被标成 ●。这是真实出现过的缺陷。
  const turns = turnsFromMessages([
    user("题目：求证 BE⊥CF。（我的作答：因为 AB=AC…）"),
    assistant("这道题你看起来做对了，是还有哪里想知道/不确定的吗？", {
      replyKind: "correct_answer_clarification",
    }),
    user("我不知道"),
  ]);
  assert.equal(turns[1].state, "open", "借用整题标记会把「我不知道」误标成想通了");
  assert.ok(!turns.some((turn) => turn.state === "got_it"), "证据未接入前不得产出 ●");
});

test("§A 节点证据挂在下一条 AI 消息上，不是这一轮正在回答的那条提问", () => {
  // 真实序列：[题目, 问1, 答1, 问2(评价答1+问下一步), 答2, 问3(评价答2)]。
  // 服务端在"提出下一个问题"的同时评价"刚才那次回答"，所以评价永远落在
  // **下一条** AI 消息上，不是这一轮学生正在回答的那条提问。曾经把
  // evaluation 读成 `assistant?.evaluation`（也就是这一轮配对的提问），
  // 结果永远读到上一轮的提问，从来读不到真正评价这次回答的那条——节点
  // 因此永远判不出 ● / ◎，聊天时从头到尾只剩 ○（真实出现过的缺陷）。
  const answer1Id = "msg-1700000000001-a1";
  const answer2Id = "msg-1700000000002-a2";
  const turns = turnsFromMessages([
    user("求证：BE⊥CF"),
    assistant("先看已知条件？"),
    user("全等，因为 AB=AC", { id: answer1Id }),
    assistant("对。那垂直怎么证？", {
      evaluation: { schemaVersion: 1, source: "ai", targetMessageId: answer1Id, verdict: "got_it" },
    }),
    user("我不知道", { id: answer2Id }),
    assistant("提示一下：对顶角", {
      evaluation: {
        schemaVersion: 1, source: "ai", targetMessageId: answer2Id, verdict: "stuck", stuckPoint: "不知道从哪下手",
      },
    }),
  ]);
  const answered = turns.filter((turn) => turn.student && turn.assistant);
  assert.equal(answered.length, 2);
  assert.equal(answered[0].student?.id, answer1Id);
  assert.equal(answered[0].state, "got_it", "答 1 的评价挂在问 2 上，不是挂在它正在回答的问 1 上");
  assert.equal(answered[1].student?.id, answer2Id);
  assert.equal(answered[1].state, "stuck");
});

test("§A Phase 2 不得产出 ◎ stuck：判定它需要 P1 的证据链", () => {
  const many: unknown[] = [user("题")];
  for (let i = 0; i < 8; i += 1) {
    many.push(assistant(`问 ${i}`));
    many.push(user("不知道"));
  }
  const states = turnsFromMessages(many).map((turn) => turn.state);
  assert.ok(!states.includes("stuck"), `Phase 2 不应出现 ◎：${states.join(",")}`);
});

test("§A 四态都有文字标签，状态不允许只靠颜色表达", () => {
  for (const state of ["open", "got_it", "stuck", "break"] as const) {
    assert.ok(NODE_LABELS[state], `缺少 ${state} 的文字标签`);
  }
});

test("W02 消息身份成为 turn 锚点：补答不换 id，做题 opener 也稳定", () => {
  const messages = [
    user("题目", { id: "msg-question" }),
    assistant("先想哪一步？", { id: "msg-prompt" }),
  ];
  const before = turnsFromMessages(messages, "solve");
  const after = turnsFromMessages([
    ...messages,
    user("我先令 y=0", { id: "msg-answer" }),
  ], "solve");

  assert.equal(before[0].id, "turn:msg-question");
  assert.equal(before[1].id, "turn:msg-prompt");
  assert.equal(after[0].id, before[0].id);
  assert.equal(after[1].id, before[1].id);
  assert.equal(after[1].student?.id, "msg-answer");
  assert.equal(turnsFromMessages([
    user("我想知道为什么", { id: "msg-chat" }),
    assistant("我们拆开看", { id: "msg-reply" }),
  ], "chat")[0].id, "turn:msg-chat");
});

// ── §A.1：断点必须接进真实失败路径 ────────────────────────────

test("§A.1 四种真实失败序列都产出 ▪，且不改动已完成轮次", () => {
  const completed = [user("题"), assistant("问1"), user("答1")];
  const cases: Array<[string, unknown[]]> = [
    ["空转录", []],
    ["只提交了题目就断线", [user("题")]],
    ["学生答完、等 AI 时断线", completed],
    ["AI 刚提问就断线", [...completed, assistant("问2")]],
  ];

  for (const [label, messages] of cases) {
    const before = turnsFromMessages(messages, "solve");
    const after = applyFailureState(before, true);
    assert.ok(after.some((turn) => turn.state === "break"), `${label} 没有产出 ▪ 断点`);
    assert.ok(
      !after.some((turn) => turn.state === "stuck"),
      `${label} 把系统失败渲染成了 ◎ 卡过`,
    );
    // 学生原文必须保留：断点不能吞掉学生已经写下的内容
    assert.equal(
      [...after].reverse().find((turn) => turn.student)?.student?.text ?? null,
      [...before].reverse().find((turn) => turn.student)?.student?.text ?? null,
      `${label} 丢掉了学生原文`,
    );
  }
});

test("§A.1 没有失败时 applyFailureState 不改动任何东西", () => {
  const turns = turnsFromMessages([user("题"), assistant("问1")], "solve");
  assert.deepEqual(applyFailureState(turns, false), turns);
});

// ── §D：折叠 ──────────────────────────────────────────────────

test("§D 当前 open turn 永远展开，最近三轮保持展开，更早的才折叠", () => {
  const groups = groupTurns(turnsFromMessages(fifteenCompletedPlusOpen()));

  const collapsed = groups.filter((group) => group.kind === "collapsed");
  assert.equal(collapsed.length, 1, "15 轮只应产生一个折叠区");
  assert.equal(collapsed[0].hiddenCount, 15 - EXPANDED_RECENT_TURNS);

  const last = groups.at(-1);
  assert.equal(last?.kind, "turn");
  assert.equal(
    last?.kind === "turn" && last.turn.awaitingStudent,
    true,
    "open turn 必须保持展开",
  );

  const expandedTurns = groups.filter((group) => group.kind === "turn");
  assert.equal(expandedTurns.length, EXPANDED_RECENT_TURNS + 1, "最近三轮 + 当前 open turn");
});

test("§D 提交的题目永远单独显示在最上方，不参与折叠", () => {
  const groups = groupTurns(turnsFromMessages(fifteenCompletedPlusOpen()));
  assert.equal(groups[0].kind, "opener");
  assert.equal(groups[0].kind === "opener" && groups[0].turn.opener, true);
});

test("§D 短会话不产生折叠区", () => {
  const groups = groupTurns(turnsFromMessages([user("题"), assistant("问"), user("答")]));
  assert.equal(groups.filter((group) => group.kind === "collapsed").length, 0);
});

test("§D 折叠预览必须是学生原话的 verbatim 前缀，不是 AI 概括", () => {
  const answer = "全等，因为 AB=AC、∠A 公共，所以 BE = CF，但是垂直这一步我还没想出来";
  const messages: unknown[] = [user("题"), assistant("问"), user(answer)];
  for (let i = 1; i <= 4; i += 1) messages.push(assistant(`后续提问 ${i}`), user(`后续回答 ${i}`));
  const turns = turnsFromMessages(messages);
  assert.equal(turns[0].opener, true);

  const preview = collapsedPreview(turns);
  assert.ok(answer.startsWith(preview.replace(/…$/, "")), `预览必须来自学生原话：${preview}`);
  assert.doesNotMatch(preview, /概括|总结|摘要|后续提问/, "预览不能取到 AI 的话");
  assert.match(preview, /…$/, "被截断时要带省略号");
});

test("§D 折叠预览在原文很短时原样返回，不加省略号", () => {
  const messages: unknown[] = [user("题"), assistant("问"), user("垂直")];
  for (let i = 1; i <= 4; i += 1) messages.push(assistant(`后续提问 ${i}`), user(`后续回答 ${i}`));
  assert.equal(collapsedPreview(turnsFromMessages(messages)), "垂直");
});

test("§D 预览截断按字符（CJK 不被切断），且空白归一化", () => {
  assert.equal(verbatimPrefix("一二三四五六", 3), "一二…");
  assert.equal(verbatimPrefix("一  二\n三"), "一 二 三");
  assert.equal(verbatimPrefix("", 10), "");
  assert.equal(verbatimPrefix("短", 10), "短");
  assert.equal(verbatimPrefix("👍👍👍", 2), "👍…");
});

test("§D 没有学生原话时预览退回中性说明，不编造内容", () => {
  const messages: unknown[] = [user("题")];
  for (let i = 1; i <= 6; i += 1) messages.push(assistant(`提问 ${i}`), user(""));
  const preview = collapsedPreview(turnsFromMessages(messages));
  assert.equal(preview, "（这一轮没有文字记录）");
  assert.doesNotMatch(preview, /题|问/);
});

test("§D 有空白作答时预览取第一个有内容的学生原话", () => {
  const messages: unknown[] = [user("题")];
  messages.push(assistant("提问 1"), user(""));
  messages.push(assistant("提问 2"), user("我想先配方"));
  for (let i = 3; i <= 6; i += 1) messages.push(assistant(`提问 ${i}`), user(`回答 ${i}`));
  assert.equal(collapsedPreview(turnsFromMessages(messages)), "我想先配方");
});

test("§D 折叠区保存的是完整 turn，展开就是原文，没有 summary 字段", () => {
  const longAnswer = "第一步我先算判别式".repeat(12);
  const messages: unknown[] = [user("题")];
  for (let i = 0; i < 6; i += 1) {
    messages.push(assistant(`提问 ${i}`));
    messages.push(user(i === 0 ? longAnswer : `答 ${i}`));
  }
  const groups = groupTurns(turnsFromMessages(messages));
  const collapsed = groups.find((group) => group.kind === "collapsed");
  assert.ok(collapsed && collapsed.kind === "collapsed");

  const first = collapsed.turns[0];
  assert.equal(first.student?.text, longAnswer);
  assert.equal(first.assistant?.text, "提问 0");
  assert.equal("summary" in first, false);
  assert.equal("preview" in first, false);
});

// ── 会话方向（solve vs chat）：配对错位是真实线上缺陷 ────────────

test("聊天模式：AI 回复归 assistant，学生的话归 student", () => {
  const messages: unknown[] = [
    user("你好！我很高兴见到你。今天想聊点什么？"),
    assistant("好奇怪呀"),
    user("你为什么在思考中"),
    assistant("你看到的思考中，通常是模型生成回答前的处理阶段。"),
  ];
  const turns = turnsFromMessages(messages, "chat");

  assert.equal(turns.length, 2, "两条 user + 两条 assistant = 两轮");
  assert.equal(turns[0].student?.text, "你好！我很高兴见到你。今天想聊点什么？");
  assert.equal(turns[0].assistant?.text, "好奇怪呀");
  assert.equal(turns[1].student?.text, "你为什么在思考中");
  assert.ok(turns[1].assistant?.text?.startsWith("你看到的"));
  assert.equal(turns.every((turn) => !turn.opener), true, "聊天里没有题目那种 opener 轮");
});

test("做题模式：题目是 opener，AI 提问归 assistant、学生回答归 student", () => {
  const messages: unknown[] = [
    user("求证：BE⊥CF"),
    assistant("先看已知条件？"),
    user("AB=AC"),
    assistant("那夹角呢？"),
  ];
  const turns = turnsFromMessages(messages, "solve");
  assert.equal(turns.length, 3);
  assert.equal(turns[0].opener, true);
  assert.equal(turns[0].student?.text, "求证：BE⊥CF");
  assert.equal(turns[0].assistant, null);
  assert.equal(turns[1].assistant?.text, "先看已知条件？");
  assert.equal(turns[1].student?.text, "AB=AC");
  assert.equal(turns[2].assistant?.text, "那夹角呢？");
  assert.equal(turns[2].awaitingStudent, true, "最后一轮在等学生回答");
  assert.equal(completedTurnCount(turns), 1);
});

test("两种模式的消息顺序在结构上相同，所以模式必须显式声明", () => {
  const messages: unknown[] = [user("A"), assistant("B"), user("C"), assistant("D")];
  const asSolve = turnsFromMessages(messages, "solve");
  const asChat = turnsFromMessages(messages, "chat");
  assert.equal(asSolve[0].opener, true);
  assert.equal(asChat[0].opener, false);
  assert.equal(asSolve[1].student?.text, "C");
  assert.equal(asChat[0].student?.text, "A");
});

test("聊天模式：缺字段 / 空数组同样不抛错", () => {
  assert.deepEqual(turnsFromMessages(undefined, "chat"), []);
  assert.doesNotThrow(() => turnsFromMessages([{}, {}], "chat"));
});

// ── §D.5 scroll anchor：折叠/展开不得让页面跳走 ────────────────

/** 造一个最小的锚点容器/元素替身，用来验证纯逻辑。 */
function fakeContainer(
  metrics: { scrollTop: number; scrollHeight: number; clientHeight: number },
  rows: Array<{ id: string; top: number }>,
) {
  return {
    ...metrics,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () =>
      rows.map((row) => ({
        getAttribute: (name: string) => (name === "data-anchor-id" ? row.id : null),
        getBoundingClientRect: () => ({ top: row.top }),
      })),
  };
}

test("§D.5 锚点记住视口里第一条可见元素及其偏移", async () => {
  const { captureConversationAnchor, CONVERSATION_ANCHOR_ATTRIBUTE } = await import(
    "../src/ui/conversationScroll.ts"
  );
  assert.equal(CONVERSATION_ANCHOR_ATTRIBUTE, "data-anchor-id");

  const anchor = captureConversationAnchor(
    fakeContainer({ scrollTop: 400, scrollHeight: 2000, clientHeight: 600 }, [
      { id: "turn:1", top: -120 }, // 已经滑出视口上方
      { id: "turn:2", top: 40 },   // 第一条还看得见的
      { id: "turn:3", top: 220 },
    ]),
  );
  assert.equal(anchor.anchorId, "turn:2");
  assert.equal(anchor.anchorOffset, 40);
});

test("§D.5 展开眼前那一行时，按锚点元素恢复而不是按高度差", async () => {
  const { captureConversationAnchor, restoreConversationScrollTop } = await import(
    "../src/ui/conversationScroll.ts"
  );
  // 读者停在 turn:2（偏移 40），展开它之后内容在**下方**长出来
  const anchor = captureConversationAnchor(
    fakeContainer({ scrollTop: 400, scrollHeight: 2000, clientHeight: 600 }, [
      { id: "turn:2", top: 40 },
    ]),
  );
  // 只看高度差会算成 400 + 300 = 700，把读者推走；
  // 按元素恢复：它现在还停在 40，所以偏移不变 → 滚动位置不动
  assert.equal(
    restoreConversationScrollTop(anchor, 2300, 600, () => 40),
    400,
    "展开眼前那一行不应改变滚动位置",
  );

  // 内容在上方长出来：元素被往下推了 300 → 补偿 300
  assert.equal(
    restoreConversationScrollTop(anchor, 2300, 600, () => 340),
    700,
  );
});

test("§D.5 拿不到锚点元素时退回高度差补偿", async () => {
  const { captureConversationAnchor, restoreConversationScrollTop } = await import(
    "../src/ui/conversationScroll.ts"
  );
  const anchor = captureConversationAnchor(
    fakeContainer({ scrollTop: 400, scrollHeight: 2000, clientHeight: 600 }, []),
  );
  assert.equal(anchor.anchorId, null);
  assert.equal(restoreConversationScrollTop(anchor, 2300, 600), 700);
  // 元素找不到了也退回几何补偿
  assert.equal(restoreConversationScrollTop(anchor, 2300, 600, () => null), 700);
});

test("§D.5 折叠时同样补偿，且不会把滚动位置设到负数", async () => {
  const { captureConversationAnchor, restoreConversationScrollTop } = await import(
    "../src/ui/conversationScroll.ts"
  );
  const anchor = captureConversationAnchor(
    fakeContainer({ scrollTop: 100, scrollHeight: 2000, clientHeight: 600 }, []),
  );
  assert.equal(restoreConversationScrollTop(anchor, 1600, 600), 0);
});

test("§D.5 补偿后的滚动位置被夹在可滚动范围内", async () => {
  const { captureConversationAnchor, restoreConversationScrollTop } = await import(
    "../src/ui/conversationScroll.ts"
  );
  const bottom = captureConversationAnchor(
    fakeContainer({ scrollTop: 1400, scrollHeight: 1800, clientHeight: 600 }, []),
  );
  assert.equal(restoreConversationScrollTop(bottom, 2000, 600), 1400);
  const tiny = captureConversationAnchor(
    fakeContainer({ scrollTop: 0, scrollHeight: 400, clientHeight: 600 }, []),
  );
  assert.equal(restoreConversationScrollTop(tiny, 400, 600), 0);
});

// ── 渲染器集成（真实 SSR）────────────────────────────────────

async function withVite(fn: (load: (path: string) => Promise<any>) => Promise<void>) {
  const { createServer } = await import("vite");
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: "custom",
    logLevel: "silent",
  });
  try {
    await fn((path: string) => vite.ssrLoadModule(path));
  } finally {
    await vite.close();
  }
}

test("转录渲染：不创建旧节点，学生原文保留且折叠行可展开", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: fifteenCompletedPlusOpen(),
        MathText,
      }),
    );

    assert.match(html, /msc-working-line/, "缺少脊线容器");
    assert.doesNotMatch(html, /data-node-state|msc-node-mark/);
    assert.match(html, /msc-line-collapsed-toggle/);
    assert.match(html, /aria-expanded="false"/);
    // 收起时预览来自学生原话
    assert.match(html, /第 1 答/);
    // 最近三轮 + open turn 完整可见
    assert.match(html, /第 15 答/);
    assert.match(html, /第 16 问/);
    assert.match(html, /<button[^>]*msc-line-collapsed-toggle/);
  });
});

test("§D.3 展开折叠区后必须渲染 TurnBody，而不是仍然只给前缀", async () => {
  const source = await readFile(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
  const collapsedBlock = source.slice(
    source.indexOf('if (group.kind === "collapsed")'),
    source.indexOf("const { turn } = group;"),
  );
  const branchStart = collapsedBlock.indexOf(") : expanded ? (");
  assert.ok(branchStart > 0, "找不到展开分支");
  // 从 `expanded ? (` 到它在三元里的结束 `) : (`
  const branchEnd = collapsedBlock.indexOf(") : (", branchStart);
  const expandedBranch = collapsedBlock.slice(branchStart, branchEnd > 0 ? branchEnd : undefined);
  assert.match(
    expandedBranch,
    /<TurnBody/,
    "展开分支必须渲染 TurnBody（完整 AI 提问 + 学生原文 + 图片）",
  );
  assert.doesNotMatch(
    expandedBranch,
    /verbatimPrefix/,
    "展开分支不能仍然只渲染前缀",
  );
});

test("§D.3 收起与展开使用同一份行集合，不会「展开后显示更少」", async () => {
  const source = await readFile(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
  const block = source.slice(
    source.indexOf('if (group.kind === "collapsed")'),
    source.indexOf("const { turn } = group;"),
  );
  assert.match(
    block,
    /const rows = expanded\s*\?\s*group\.turns\.slice\(0, visibleCount\)\s*:\s*group\.turns;/,
    "收起时也必须渲染完整行集合，只有「继续展开」才分批",
  );
});

test("§A.1 转录渲染：失败产出 ▪ 并说明不是学生的问题", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("题"), assistant("先看这一步？"), user("AB=AC")],
        failed: true,
        refunded: true,
        MathText,
      }),
    );
    assert.match(html, /msc-line-break-note/);
    assert.doesNotMatch(html, /data-node-state/);
    assert.doesNotMatch(html, /data-node-state="stuck"/, "系统错误不得被渲染成学生卡过");
    assert.match(html, /不是你的答案有问题/);
    assert.match(html, /没有计入额度/);
    assert.match(html, /AB=AC/, "失败时仍保留学生原文");
    assert.doesNotMatch(html, /paper-pencil-spine|msc-line-ordinal/, "不渲染已隐藏的脊线与序号");
  });
});

test("「等你」短语写在 open 节点那一轮内部，AI 刚问完就出现", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("题"), assistant("先看这一步？")],
        awaitingLabel: "正在等你 · 不着急",
        MathText,
      }),
    );
    // V2：短语在提问正下方，且都在**同一个 open 轮**里。
    // 锚定 is-open 那一轮来取范围，避免匹配到前面的题目轮。
    const openTurn = html.match(/<li[^>]*class="msc-line-item is-open"[^>]*>([\s\S]*?)<\/li>/);
    assert.ok(openTurn, "没有渲染出 open 轮");
    const body = openTurn[1];
    assert.match(body, /msc-line-question/, "open 轮里应当有 AI 的提问");
    assert.match(body, /msc-line-awaiting/, "open 轮里应当有等你短语");
    assert.match(body, /正在等你 · 不着急/);
    // 顺序也要求：提问在前、等你短语在后（V2 的排法）
    assert.ok(
      body.indexOf("msc-line-question") < body.indexOf("msc-line-awaiting"),
      "等你短语必须排在提问下方",
    );
  });
});

test("流式占位消息还是空文本时不挂「等你」短语，避免和「思考中」同时出现", async () => {
  // 流式回复会先塞一条空文本的 assistant 占位消息，delta 到达前它按定义
  // 就是"AI 说了话、学生没回"（awaitingStudent=true），如果这时候也显示
  // "正在等你"，会跟外层同时显示的"思考中"占位自相矛盾：AI 明明还没问出
  // 任何东西，界面却同时说"轮到你了"和"还在想"。真实出现过的缺陷。
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("题"), assistant("")],
        awaitingLabel: "正在等你 · 不着急",
        MathText,
      }),
    );
    assert.doesNotMatch(html, /msc-line-awaiting/, "占位消息还没有可见文字时不该显示等你短语");
    assert.doesNotMatch(html, /正在等你/);
  });
});

test("流式内容开始出现文字后，才认为轮到学生、可以显示「等你」短语", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("题"), assistant("先看这一")], // 流式逐字到达，尚未完成
        awaitingLabel: "正在等你 · 不着急",
        MathText,
      }),
    );
    assert.match(html, /msc-line-awaiting/);
    assert.match(html, /正在等你/);
  });
});

test("已经答完的轮次不挂「等你」短语", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("题"), assistant("问1"), user("答1")],
        awaitingLabel: "正在等你 · 不着急",
        MathText,
      }),
    );
    assert.doesNotMatch(html, /msc-line-awaiting/, "没有 open turn 时不该显示等你短语");
  });
});

test("「等你」短语在转录里只出现一次", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("题"), assistant("问1"), user("答1"), assistant("问2")],
        awaitingLabel: "等待标记",
        MathText,
      }),
    );
    assert.equal(html.split("等待标记").length - 1, 1, "等待短语重复渲染了");
  });
});

test("V2 的等你短语不含「正在推理」这类后台词", async () => {
  const { AWAITING_STUDENT_PHRASES } = await import("../src/ui/statusPhrases.ts");
  for (const phrase of Object.values(AWAITING_STUDENT_PHRASES)) {
    assert.doesNotMatch(phrase, /推理|思维|内部|后台|token/i, `违规措辞：${phrase}`);
  }
});

test("聊天模式渲染：学生的话有容器，AI 的话是页面上的声音", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("学生说的话"), assistant("AI 的回复")],
        mode: "chat",
        MathText,
      }),
    );
    const studentBlock = html.match(/class="msc-line-answer is-chat"[^>]*>([\s\S]*?)<\/div>/);
    const assistantBlock = html.match(/class="msc-line-reply"[^>]*>([\s\S]*?)<\/div>/);
    assert.ok(studentBlock, "缺少学生的话的容器");
    assert.ok(assistantBlock, "缺少 AI 回复的容器");
    assert.match(studentBlock[1], /学生说的话/, "学生的话被放进了 AI 的容器");
    assert.match(assistantBlock[1], /AI 的回复/, "AI 的回复被放进了学生的容器");
    assert.doesNotMatch(html, /paper-pencil-spine|msc-line-ordinal/);
  });
});

test("做题模式渲染：AI 提问用 serif 容器，学生作答在 vellum 块", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const MathText = ({ text }: { text: string }) => React.createElement("span", null, text);

    const html = renderToString(
      React.createElement(WorkingLineTranscript, {
        messages: [user("题"), assistant("先看已知条件？"), user("AB=AC")],
        mode: "solve",
        MathText,
      }),
    );
    const question = html.match(/class="msc-line-question"[^>]*>([\s\S]*?)<\/div>/);
    const answer = html.match(/class="msc-line-answer"[^>]*>([\s\S]*?)<\/div>/);
    assert.ok(question && answer);
    assert.match(question[1], /先看已知条件/);
    assert.match(answer[1], /AB=AC/);
    assert.doesNotMatch(html, /msc-line-answer is-chat/);
  });
});

// ── 样式契约 ──────────────────────────────────────────────────

test("脊线与节点使用 Phase 1 预留的 token，而不是散落的字面量", async () => {
  const css = await readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8");
  const start = css.indexOf(".msc-working-line");
  assert.ok(start > 0, "msc-theme.css 缺少 Working Line 样式");
  const block = css.slice(start);
  for (const token of ["--line-x", "--node", "--turn-gap", "--turn-collapsed", "--tap"]) {
    assert.match(block, new RegExp(`var\\(${token}\\)`), `Working Line 样式没有使用 ${token}`);
  }
  const breakRule = block.match(/\.msc-node-mark\.is-break[^{]*\{[^}]*\}/);
  assert.ok(breakRule, "缺少 ▪ 断点样式");
  assert.match(breakRule[0], /--msc-node-ink:\s*var\(--ink\)/);
  assert.doesNotMatch(breakRule[0], /var\(--zhu\)/);
});

test("脊线在 reduced motion 下不做动画", async () => {
  const css = await readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf(".msc-working-line"));
  assert.match(block, /@media \(prefers-reduced-motion: reduce\)/);
});

test("折叠轮次与展开轮次不再创建页边节点或脊线", async () => {
  const source = await readFile(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /<NodeMark|msc-line-margin|msc-line-ordinal|paper-pencil-spine/);
  const css = await readFile(new URL("../src/msc-theme.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /msc-line-margin|msc-line-ordinal|\.msc-line-list::before/);
  assert.doesNotMatch(css, /\.msc-line-collapsed-row[^{}]*\.msc-node-(?:mark|label)/);
  assert.match(css, /\.msc-line-list\s*\{[^}]*position:\s*relative/);
});

test("换了一条会话要收起折叠区，但追加消息不能重置", async () => {
  const source = await readFile(new URL("../src/ui/WorkingLineTranscript.tsx", import.meta.url), "utf8");
  // 转录不会因 messages 变化而重新挂载，必须显式重置
  assert.match(source, /useEffect\(\(\) => \{\s*setExpanded\(false\);/, "缺少切换会话时的折叠重置");

  const keyBlock = source.slice(source.indexOf("const sessionKey"), source.indexOf("useEffect", source.indexOf("const sessionKey")));
  // 判据不能用 turn.id：它由下标生成，永远是 turn:0，换会话也不变
  assert.doesNotMatch(keyBlock, /turns\[0\]\.id/, "turn.id 判定不了会话切换");
  /*
   * 判据也不能带消息条数或末条正文：那样任何新消息都会重置展开状态，
   * 把正在往上阅读旧轮次的用户打断。只看第一条消息。
   */
  assert.doesNotMatch(keyBlock, /messages\.length/, "条数变化不是换会话");
  assert.doesNotMatch(keyBlock, /at\(-1\)/, "末条正文变化不是换会话");
  assert.match(keyBlock, /transcriptSessionKey\(messages\)/, "必须用只看首条的会话标识");
});

test("重复消息 id 不会制造重复轮次 key，且第一次出现的锚点保持稳定", async () => {
  const { turnsFromMessages } = await import("../src/ui/workingLineModel.ts");
  const first = turnsFromMessages([
    { id: "msg-opener", role: "user", displayText: "题目" },
    { id: "msg-prompt", role: "assistant", displayText: "先想哪一步？" },
    { id: "msg-answer-1", role: "user", displayText: "第一步" },
    { id: "msg-prompt", role: "assistant", displayText: "重复导入的提问" },
    { id: "msg-answer-2", role: "user", displayText: "第二步" },
  ], "solve");
  assert.equal(new Set(first.map((turn) => turn.id)).size, first.length);
  assert.equal(first[1].id, "turn:msg-prompt");
  assert.match(first[2].id, /^turn:msg-prompt:duplicate-/);

  const appended = turnsFromMessages([
    { id: "msg-opener", role: "user", displayText: "题目" },
    { id: "msg-prompt", role: "assistant", displayText: "先想哪一步？" },
    { id: "msg-answer-1", role: "user", displayText: "第一步" },
    { id: "msg-prompt", role: "assistant", displayText: "重复导入的提问" },
    { id: "msg-answer-2", role: "user", displayText: "第二步" },
    { id: "msg-prompt-3", role: "assistant", displayText: "最后再看这里。" },
  ], "solve");
  assert.equal(appended[1].id, first[1].id);
  assert.equal(appended[2].id, first[2].id);
  assert.equal(new Set(appended.map((turn) => turn.id)).size, appended.length);
});

test("loading shimmer imports its stylesheet and honors reduced motion", async () => {
  const source = await readFile(new URL("../src/ui/LoadingShimmer.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../src/ui/LoadingShimmer.css", import.meta.url), "utf8");
  assert.match(source, /import "\.\/LoadingShimmer\.css"/);
  assert.doesNotMatch(css, /var\(--edge\)|var\(--paper\)|height:\s*7rem|msc-loading-shimmer-block/);
  assert.match(css, /background: color-mix\(in oklab, var\(--ink\) 8%, transparent\)/);
  assert.match(css, /linear-gradient\(90deg, transparent, color-mix\(in oklab, var\(--ink\) 8%, transparent\), transparent\)/);
  assert.match(source, /"profile" \| "context" \| "tools"/);
  assert.match(css, /translateX\(-100%\)/);
  assert.match(css, /to\s*\{\s*transform:\s*translateX\(100%\)/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*animation:\s*none/);
});

test("等待渲染只保留三颗球和状态文案，不再挂工具 shimmer", async () => {
  await withVite(async (load) => {
    const React = (await import("react")).default;
    const { renderToString } = await import("react-dom/server");
    const { default: WorkingLineTranscript } = await load("/src/ui/WorkingLineTranscript.tsx");
    const html = renderToString(React.createElement(WorkingLineTranscript, {
      messages: [],
      MathText: ({ text }: { text: string }) => React.createElement("span", null, text),
      pendingIndicator: "Waiting for teacher",
    }));
    assert.match(html, /role="status"/);
    assert.match(html, /Waiting for teacher/);
    assert.match(html, /msc-bounce/);
    assert.doesNotMatch(html, /shimmer|msc-line-pending-glyph|msc-line-margin/);
  });
});
