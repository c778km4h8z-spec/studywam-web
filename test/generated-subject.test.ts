import test from "node:test";
import assert from "node:assert/strict";
import { parseGeneratedSubject } from "../shared/generatedSubject.ts";
import { parseGeneratedHistoryTitle } from "../shared/historyTitle.ts";

const BODY = "先看第一步，你觉得这里应该用什么公式？";

test("五个科目都能识别，其他对应 general", () => {
  const cases: [string, string][] = [["数学", "math"], ["化学", "chemistry"], ["物理", "physics"], ["生物", "biology"], ["其他", "general"]];
  for (const [label, subject] of cases) {
    assert.deepEqual(parseGeneratedSubject(`${BODY}\n科目：${label}`), { subject, text: BODY }, label);
  }
});

test("全角和半角冒号、行首行尾空格、加粗都接受", () => {
  for (const line of ["科目:数学", "科目：数学", "科目: 数学", "科目 ： 数学", "   科目：数学   ", "\t科目：数学\t", "**科目：数学**", "科目：数学。"]) {
    assert.deepEqual(parseGeneratedSubject(`${BODY}\n${line}`), { subject: "math", text: BODY }, JSON.stringify(line));
  }
});

test("紧挨在标题行之前：科目行被去掉，标题行原样留给标题解析", () => {
  const text = `${BODY}\n科目：物理\n标题：受力分析`;
  const parsed = parseGeneratedSubject(text);
  assert.equal(parsed.subject, "physics");
  assert.equal(parsed.text, `${BODY}\n标题：受力分析`);
  assert.deepEqual(parseGeneratedHistoryTitle(parsed.text), { text: BODY, title: "受力分析" });

  // 科目行和标题行之间隔空行
  const spaced = parseGeneratedSubject(`${BODY}\n\n科目：化学\n\n标题：配平方程式`);
  assert.equal(spaced.subject, "chemistry");
  assert.equal(spaced.text, `${BODY}\n\n\n标题：配平方程式`);
  assert.equal(parseGeneratedHistoryTitle(spaced.text).title, "配平方程式");
});

test("在最后一行：去掉科目行和结尾空白", () => {
  assert.deepEqual(parseGeneratedSubject(`${BODY}\n\n科目：生物\n\n`), { subject: "biology", text: BODY });
  assert.deepEqual(parseGeneratedSubject(`${BODY}\r\n科目：生物\r\n`), { subject: "biology", text: BODY });
});

test("没有科目行：返回 null，正文原样", () => {
  for (const text of [BODY, `${BODY}\n标题：二次函数求根`, "", "   ", "科目"]) {
    assert.deepEqual(parseGeneratedSubject(text), { subject: null, text }, JSON.stringify(text));
  }
  assert.deepEqual(parseGeneratedSubject(undefined), { subject: null, text: "" });
  assert.deepEqual(parseGeneratedSubject(null), { subject: null, text: "" });
});

test("值不在五个之内：null，正文不变", () => {
  for (const value of ["经济", "英语", "数学和物理", "math", "General", "", "数", "其它", "数学 / 化学"]) {
    const text = `${BODY}\n科目：${value}`;
    assert.deepEqual(parseGeneratedSubject(text), { subject: null, text }, value);
    const withTitle = `${text}\n标题：某题`;
    assert.deepEqual(parseGeneratedSubject(withTitle), { subject: null, text: withTitle }, value);
  }
});

test("正文中间的「科目：」不认；既不在最后一行也不紧挨标题行", () => {
  const middle = `科目：数学\n${BODY}`;
  assert.deepEqual(parseGeneratedSubject(middle), { subject: null, text: middle });
  const inside = `${BODY}\n科目：数学\n再想一想这一步。`;
  assert.deepEqual(parseGeneratedSubject(inside), { subject: null, text: inside });
  // 科目行在开头，后面还隔着正文再接标题：不紧挨标题行
  const farFromTitle = `科目：数学\n${BODY}\n标题：某题`;
  assert.deepEqual(parseGeneratedSubject(farFromTitle), { subject: null, text: farFromTitle });
  // 同一行里夹着的不算
  const inline = `${BODY}（这是科目：数学 的题）`;
  assert.deepEqual(parseGeneratedSubject(inline), { subject: null, text: inline });
});

test("只有科目行：科目被识别，正文为空", () => {
  assert.deepEqual(parseGeneratedSubject("科目：数学"), { subject: "math", text: "" });
});
