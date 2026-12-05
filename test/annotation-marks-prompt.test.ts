import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  ANNOTATION_MARKS_RULES, annotationMarksApply, annotationMarksEnabled, auditAnnotationMarks, latestLearnerText,
} from "../cloudflare/api/ai/annotationMarks.ts";
import { parseHistorySummaryRequest } from "../shared/historySummary.ts";
import { sanitizeTeacherToolText } from "../shared/teacherToolText.ts";
import { plainMarkedReply } from "../shared/annotationMarks.ts";

const STUDENT = "因为 Cu 的电子比较多。Cu²⁺ 是 3d⁹，d 轨道有空位，所以看到蓝色。";
const fence = (marks: unknown[]) => "```study-marks\n" + JSON.stringify({ marks }) + "\n```\n";
const GOOD = fence([{ id: 1, kind: "cross", verdict: "wrong", main: true, quote: "Cu 的电子比较多" }, { id: 2, kind: "circle", verdict: "right", quote: "有空位" }])
  + "[[mark:1]] 开头这句不对。\n\n[[mark:2]] 抓得准。";

test("批改规则：第一句就是默认不批，并列出不该批的情形（用户 2026-11-01：不要每次都批）", () => {
  const lines = ANNOTATION_MARKS_RULES.split("\n");
  assert.match(lines[1], /^Most turns get no marks\./);
  assert.match(ANNOTATION_MARKS_RULES, /Never mark: small talk, a question, a short reply/);
  assert.match(ANNOTATION_MARKS_RULES, /fully correct and nothing needs emphasis, do not mark/);
  assert.match(ANNOTATION_MARKS_RULES, /```study-marks/);
  assert.match(ANNOTATION_MARKS_RULES, /At most 4 marks/);
  assert.match(ANNOTATION_MARKS_RULES, /\[\[mark:N\]\]/);
  assert.match(ANNOTATION_MARKS_RULES, /do not use a mark or an insert to hand over the final answer/i);
  assert.ok(!/[⺀-鿿]/.test(ANNOTATION_MARKS_RULES), "规则用英文写，不增加中文字面量");
  // D1-4：学生订正 / 不同意之后，老师重看并用 resolve 给结论
  assert.match(ANNOTATION_MARKS_RULES, /\[\[fix:N\]\].*\[\[dispute:N\]\]/);
  assert.match(ANNOTATION_MARKS_RULES, /"resolve":\[\{"of":1,"result":"fixed"\}\]/);
  assert.match(ANNOTATION_MARKS_RULES, /"retracted" if your mark was wrong/);
  assert.match(ANNOTATION_MARKS_RULES, /give one more hint, not the answer/);
});

test("批改规则只给独自辅导的老师在做题 / 聊天的正常回合；开关只认 \"1\"", () => {
  assert.equal(annotationMarksEnabled({ STUDY_ANNOTATION_MARKS_ENABLED: "1" }), true);
  for (const value of [undefined, "0", "true", 1, ""]) assert.equal(annotationMarksEnabled({ STUDY_ANNOTATION_MARKS_ENABLED: value }), false);
  const base = { enabled: true, teammate: false, teacherTurn: false, phase: "default", mode: "solve" };
  assert.equal(annotationMarksApply(base), true);
  assert.equal(annotationMarksApply({ ...base, mode: "chat" }), true);
  assert.equal(annotationMarksApply({ ...base, teammate: true, teacherTurn: true }), true, "队友页里的老师");
  assert.equal(annotationMarksApply({ ...base, enabled: false }), false);
  assert.equal(annotationMarksApply({ ...base, teammate: true }), false, "同学不批");
  assert.equal(annotationMarksApply({ ...base, mode: "explain" }), false, "讲题页有自己的批注");
  assert.equal(annotationMarksApply({ ...base, mode: "batch_check" }), false);
  assert.equal(annotationMarksApply({ ...base, phase: "question_extraction" }), false);
});

test("回复写完后的校验：没批改不记录；有效批改不记录；坏条目只记原因、不记学生原文", () => {
  const messages = [{ role: "assistant", content: "说说你的想法？" }, { role: "user", content: [{ type: "text", text: STUDENT }, { type: "image", source: {} }] }];
  assert.equal(latestLearnerText(messages), STUDENT);
  const logs: unknown[] = [];
  const log = (event: string, detail: unknown) => logs.push([event, detail]);
  assert.equal(auditAnnotationMarks([{ type: "text", text: "好的，我们继续。" }], messages, log), null);
  assert.deepEqual(auditAnnotationMarks([{ type: "text", text: GOOD }], messages, log), { marks: 2, rejected: [], malformed: false });
  assert.deepEqual(logs, []);
  const bad = fence([{ id: 1, kind: "tick", verdict: "wrong", quote: "Cu 的电子比较多" }, { id: 2, kind: "cross", verdict: "wrong", quote: "原文里没有" }]) + "[[mark:1]] 一。\n\n[[mark:2]] 二。";
  auditAnnotationMarks([{ type: "text", text: bad }], messages, log);
  assert.deepEqual(logs, [["annotation_marks_rejected", { marks: 0, rejected: ["kind_verdict_mismatch", "quote_not_found"], malformed: false }]]);
  assert.ok(!JSON.stringify(logs).includes("Cu"), "日志里没有学生原文");
  // 做题页：节点标记在第一行，批改代码块紧跟其后
  const withNode = '<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"stuck"}</node-evaluation>\n' + GOOD;
  assert.deepEqual(auditAnnotationMarks(withNode, messages, log), { marks: 2, rejected: [], malformed: false });
});

test("老师工具文字过滤器不会动批改代码块（流式过滤器在回复路上）", () => {
  assert.equal(sanitizeTeacherToolText(GOOD), GOOD);
});

test("摘要请求：老师回复里的批改代码块和编号不进摘要；学生原文不变", () => {
  const parsed = parseHistorySummaryRequest({ mode: "solve", messages: [{ role: "user", text: STUDENT }, { role: "assistant", text: GOOD }] });
  assert.ok(parsed);
  assert.equal(parsed!.messages[0].text, STUDENT);
  assert.equal(parsed!.messages[1].text, "开头这句不对。\n\n抓得准。");
  assert.equal(plainMarkedReply("普通回复\n\n第二段"), "普通回复\n\n第二段");
});

test("接线：开关打开时规则放在老师的固定策略里（学生数据之前），写完后只做校验", async () => {
  const source = await readFile(new URL("../cloudflare/api/ai/study-answer.js", import.meta.url), "utf8");
  const rules = source.indexOf("if (marksOn) resolvedSystem = `${resolvedSystem}\\n\\n${ANNOTATION_MARKS_RULES}`;");
  assert.ok(rules > 0, "规则按开关加入");
  assert.ok(rules > source.indexOf("resolvedSystem = `${resolvedSystem}\\n\\n${reviewChat.rules}`"), "排在复习规则之后");
  assert.ok(rules < source.indexOf("if (memoryText) resolvedSystem"), "排在记忆等学生数据之前（前缀缓存）");
  assert.match(source, /if \(marksOn\) \{ try \{ auditAnnotationMarks\(data\?\.content, messages\); \} catch/);
});
