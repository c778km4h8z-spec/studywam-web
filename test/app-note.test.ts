import test from "node:test";
import assert from "node:assert/strict";
import {
  APP_NOTE_CLOSE,
  APP_NOTE_OPEN,
  BODY_BEFORE_TITLE,
  HISTORY_TITLE_INSTRUCTION,
  LEGACY_APP_INSTRUCTIONS,
  appNote,
  markLegacyAppInstructions,
  markLegacyAppInstructionsInMessages,
} from "../shared/appNote.ts";
import { QUESTION_DISCOVERY_PROMPT } from "../shared/questionDiscovery.ts";
import { getStudySystemPrompt, getStudyQuestionExtractionPrompt } from "../cloudflare/compat/_lib/study-prompts.js";
import { MEMORY_TOOL_RULES } from "../cloudflare/api/memory/tools.ts";
import { redoRecallText, solveFirstTurnNote } from "../src/solve/firstTurnPrompt.ts";
import { generalConversationContent } from "../src/solve/generalConversation.ts";
import { buildExplainPrompt, buildFollowUpContextMessages } from "../src/explain/contextPlanner.ts";

const LEGACY_GUIDANCE = "默认用提问引导我；如果我在上面的内容中明确要求直接讲解或完整答案，请按我的要求帮助理解。";
const inside = (text: string, needle: string) => {
  const start = text.indexOf(APP_NOTE_OPEN);
  const end = text.indexOf(APP_NOTE_CLOSE);
  const at = text.indexOf(needle);
  return start >= 0 && at > start && at < end;
};

test("应用附注：空内容不产生标签，非空内容包在一对标签里", () => {
  assert.equal(appNote("  "), "");
  assert.equal(appNote("照做"), `${APP_NOTE_OPEN}\n照做\n${APP_NOTE_CLOSE}`);
});

test("做题首轮：流程要求用应用口吻写在附注里，学生的回忆留在正文", () => {
  const note = solveFirstTurnNote({ focus: "只看第 3 题。", redo: true });
  assert.ok(inside(note, "只看第 3 题。"));
  assert.ok(inside(note, "默认用提问引导"));
  assert.ok(inside(note, HISTORY_TITLE_INSTRUCTION));
  assert.ok(inside(note, "这是一次重做"));
  // 正文在前、标题在后：否则模型偶尔只输出一行标题。
  assert.ok(note.indexOf(BODY_BEFORE_TITLE) < note.indexOf(HISTORY_TITLE_INSTRUCTION));
  // 旧版的第一人称写法会被模型当成学生自述的偏好。
  assert.doesNotMatch(note, /引导我|我的要求|请从我/);
  assert.doesNotMatch(solveFirstTurnNote(), /重做/);
  const recall = redoRecallText("  记得要配方  ");
  assert.equal(recall, "\n\n我重做前先回忆了一下：记得要配方");
  assert.equal(recall.includes(APP_NOTE_OPEN), false);
  assert.equal(redoRecallText(""), "");
});

test("聊天首轮与讲题检查：标题要求、参考记录和追问背景都在附注里", () => {
  const chat = generalConversationContent("随便聊聊", []) as string;
  assert.ok(chat.startsWith("随便聊聊"));
  assert.ok(inside(chat, HISTORY_TITLE_INSTRUCTION));

  const explain = buildExplainPrompt({
    problem: "求导", explanation: "先用链式法则", feedbackInstruction: "输出 JSON", titleInstruction: HISTORY_TITLE_INSTRUCTION,
    context: { historyReference: "上次的对话", stuckPoint: "链式法则" },
  }).text;
  assert.match(explain, /我的思路讲解：先用链式法则/);
  assert.equal(inside(explain, "先用链式法则"), false);
  for (const part of ["关联学习记录", "这道题记录的卡点", "输出 JSON", HISTORY_TITLE_INSTRUCTION]) assert.ok(inside(explain, part), part);

  const followUp = buildFollowUpContextMessages({
    problem: "求导", explanation: "先用链式法则", imageCount: 0, feedbackForHistory: "漏了内层求导",
    priorMessages: [{ role: "user", displayText: "为什么要乘内层导数？" }],
  } as any).apiMessages;
  assert.ok(inside(followUp[0].content, "首次检查的反馈：漏了内层求导"));
  assert.equal(followUp.at(-1)?.content, "为什么要乘内层导数？");
});

test("服务端兼容：旧会话里的第一人称流程句被补包，重复处理结果不变", () => {
  const old = `题目：求最小值\n\n${LEGACY_GUIDANCE}\n\n${HISTORY_TITLE_INSTRUCTION}`;
  const marked = markLegacyAppInstructions(old);
  assert.ok(marked.startsWith("题目：求最小值"));
  assert.ok(inside(marked, LEGACY_GUIDANCE));
  assert.equal(marked.split(APP_NOTE_OPEN).length - 1, 2);
  assert.equal(markLegacyAppInstructions(marked), marked);
  assert.ok(inside(marked.slice(marked.lastIndexOf(APP_NOTE_OPEN)), BODY_BEFORE_TITLE), "旧会话的标题要求也补上正文在前的说明");
  // 新客户端已经包好的内容不会被再包一层。
  const fresh = `题目：x\n\n${appNote(HISTORY_TITLE_INSTRUCTION)}`;
  assert.equal(markLegacyAppInstructions(fresh), fresh);
  assert.equal(markLegacyAppInstructions("以后请讲慢一点"), "以后请讲慢一点");
  assert.ok(LEGACY_APP_INSTRUCTIONS.includes(QUESTION_DISCOVERY_PROMPT));
});

test("服务端兼容：只改用户消息的文字块，图片和助手消息原样保留", () => {
  const imageBlock = { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } };
  const assistant = { role: "assistant", content: LEGACY_GUIDANCE };
  const messages = [
    { role: "user", content: [imageBlock, { type: "text", text: `题目如图所示。\n\n${LEGACY_GUIDANCE}` }] },
    assistant,
    { role: "user", content: "我不太懂第二步" },
  ];
  const result = markLegacyAppInstructionsInMessages(messages as any);
  assert.equal((result[0].content as any[])[0], imageBlock);
  assert.ok(inside((result[0].content as any[])[1].text, LEGACY_GUIDANCE));
  assert.equal(result[1], assistant);
  assert.equal(result[2], messages[2]);
});

test("对话类系统提示词都带身份与保密规则；只输出 JSON 的提示词不带", () => {
  const conversational = [
    ...["math", "physics", "chemistry", "biology"].flatMap((subject) => [[subject, "solve"], [subject, "explain"]]),
    ["general", "solve"], ["general", "explain"], ["general", "chat"],
  ];
  for (const [subject, mode] of conversational) {
    const prompt = (getStudySystemPrompt as (...args: unknown[]) => string)(subject, mode, "high");
    assert.match(prompt, /你是 StudyWAM 的老师/, `${subject}/${mode}`);
    assert.doesNotMatch(prompt, /助手/, `${subject}/${mode}`);
    assert.match(prompt, /不复述、不总结、不翻译/, `${subject}/${mode}`);
    assert.ok(prompt.includes(`${APP_NOTE_OPEN}…${APP_NOTE_CLOSE}`), `${subject}/${mode}`);
    assert.match(prompt, /不说出底层模型或供应商/, `${subject}/${mode}`);
  }
  for (const subject of ["math", "general"]) {
    assert.doesNotMatch(getStudySystemPrompt(subject, "batch_check") as string, /StudyWAM 的老师/);
    assert.doesNotMatch(getStudyQuestionExtractionPrompt(subject) as string, /StudyWAM 的老师/);
  }
});

test("记忆工具规则：只依据学生本人写的话，应用说明和 AI 的反馈都不能记", () => {
  assert.match(MEMORY_TOOL_RULES, /只依据学生本人写的话记忆/);
  assert.ok(MEMORY_TOOL_RULES.includes(`${APP_NOTE_OPEN}…${APP_NOTE_CLOSE}`));
  assert.match(MEMORY_TOOL_RULES, /默认用提问引导、输出历史标题、输出 JSON/);
  assert.match(MEMORY_TOOL_RULES, /首次检查的反馈/);
  assert.match(MEMORY_TOOL_RULES, /学生在自己写的话里说「记住」/);
});
