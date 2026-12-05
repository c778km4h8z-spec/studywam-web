import test from "node:test";
import assert from "node:assert/strict";
import {
  HISTORY_SUBJECT_INSTRUCTION,
  HISTORY_TITLE_INSTRUCTION,
  LEGACY_APP_INSTRUCTIONS,
  markLegacyAppInstructions,
} from "../shared/appNote.ts";
import { getStudySystemPrompt } from "../cloudflare/compat/_lib/study-prompts.js";
import { solveFirstTurnNote } from "../src/solve/firstTurnPrompt.ts";
import { generalConversationContent } from "../src/solve/generalConversation.ts";

const NOTES = {
  math: "数学：请学生说出这一步依据的定义、公式或定理；留意定义域、分类讨论、验根和特殊情况。",
  chemistry: "化学：很多题考概念而不是计算。涉及概念、定义或规律时（比如什么是复分解反应），先问学生能不能自己说出来；需要计算时（比如按化学方程式算质量、溶质质量分数），按方程式一步步引导。化学式、离子符号、方程式的配平和条件要规范。",
  physics: "物理：先确认研究对象、涉及的物理量和规律（比如受力分析、欧姆定律、二力平衡条件），再代入计算；现象和规律题先问「为什么会这样」。单位和矢量方向要写清楚。",
  biology: "生物：多数题考结构、功能和过程的理解，不是计算。先问学生能说出相关结构叫什么、有什么功能，或某个生理过程怎样发生；引导他把结构和功能对应起来，或顺着一条因果链推理。术语要准确（比如「呼吸作用」和「呼吸运动」）。",
};
const OTHER_NOTE = "这道题可能来自经济、商业、语言、人文、社会科学或其他学科，不限于数理化生。遇到有多种合理答案的题目（论述、翻译、观点分析），引导学生把自己的理由讲清楚，并说明什么样的答案算站得住；不要把你的个人偏好当成唯一标准。提示阶梯里的「公式」在这类学科里对应概念、模型、材料里的线索或写作结构。";
const INTRO = "学生没有选学科，按题目所属学科取下面对应的要点。";

test("K1：general 做题提示词按顺序含说明、四门学科要点原文和原 general 段", () => {
  const general = getStudySystemPrompt("general", "solve") as string;
  const section = general.slice(general.indexOf("## 本学科要点"));
  const expected = [INTRO, NOTES.math, NOTES.chemistry, NOTES.physics, NOTES.biology, OTHER_NOTE].join("\n");
  assert.ok(section.startsWith(`## 本学科要点\n${expected}`));
});

test("K1：四门学科自己的做题提示词不变，只含自己的要点", () => {
  for (const [subject, note] of Object.entries(NOTES)) {
    const prompt = getStudySystemPrompt(subject, "solve") as string;
    assert.ok(prompt.includes(`## 本学科要点\n${note}`), subject);
    assert.ok(!prompt.includes(INTRO), subject);
    assert.ok(!prompt.includes(OTHER_NOTE), subject);
    for (const [other, text] of Object.entries(NOTES)) {
      if (other !== subject) assert.ok(!prompt.includes(text), `${subject} 不应含 ${other}`);
    }
  }
});

test("K1：general 的闲聊、讲题、查错提示词不含合并要点", () => {
  for (const mode of ["chat", "explain", "batch_check"]) {
    assert.ok(!(getStudySystemPrompt("general", mode) as string).includes(INTRO), mode);
  }
});

test("K1：科目指令是单独常量，不改标题指令，不进旧指令补包表，也没有被任何请求使用", () => {
  assert.equal(
    HISTORY_TITLE_INSTRUCTION,
    "回复末尾请另起一行，严格按“标题：内容”格式输出一个不超过 10 个字的历史标题，概括学生想学或想问的内容（题目、话题），不要写这次回答的结果、状态、能不能做或报错（例如：标题：二次函数求根），标题行必须是最后一行，不要添加其他内容。",
  );
  assert.notEqual(HISTORY_SUBJECT_INSTRUCTION, HISTORY_TITLE_INSTRUCTION);
  assert.ok(!LEGACY_APP_INSTRUCTIONS.includes(HISTORY_SUBJECT_INSTRUCTION));
  assert.ok(HISTORY_SUBJECT_INSTRUCTION.includes("标题行之前另起一行"));
  assert.ok(HISTORY_SUBJECT_INSTRUCTION.includes("“科目：内容”"));
  assert.ok(HISTORY_SUBJECT_INSTRUCTION.includes("数学 / 化学 / 物理 / 生物 / 其他"));
  assert.match(HISTORY_SUBJECT_INSTRUCTION, /闲聊.*其他/);
  assert.ok(!solveFirstTurnNote({ focus: "x", redo: true }).includes(HISTORY_SUBJECT_INSTRUCTION));
  const general = generalConversationContent("你好", []);
  assert.equal(typeof general, "string"); // 无图片时返回纯文本（有图片时才是内容块数组）
  assert.ok(!(general as string).includes(HISTORY_SUBJECT_INSTRUCTION));
  assert.equal(markLegacyAppInstructions(HISTORY_SUBJECT_INSTRUCTION), HISTORY_SUBJECT_INSTRUCTION);
});
