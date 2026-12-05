import test from "node:test";
import assert from "node:assert/strict";
import { layoutMarks, boxDist, type LayoutMarkInput, type LayoutResult } from "../src/annotation/markLayout.ts";
import { samplePoints, seededRandom, type Box } from "../src/annotation/markShapes.ts";
import type { MarkKind } from "../shared/annotationMarks.ts";

// 模拟作业纸排版：16px 字、3 倍行距、左内边距 18、右侧 30 留白。
const LINE = 48, CONTENT_TOP = 12.5, CONTENT_H = 23, PAD_TOP = 14, PAD_LEFT = 18, GUTTER = 30;
const widthOf = (ch: string) => (/\s/.test(ch) ? 4.5 : ch.codePointAt(0)! > 0x2e80 ? 16 : 9);

type Sheet = { glyphs: Box[]; bounds: Box; charBox: (Box | null)[]; lineOfChar: number[] };
function typeset(text: string, contentWidth: number, lineHeight = LINE): Sheet {
  const charBox: (Box | null)[] = [], lineOfChar: number[] = [], glyphs: Box[] = [];
  let x = 0, line = 0;
  for (const ch of text) {
    const w = widthOf(ch);
    if (x + w > contentWidth && x > 0) { line += 1; x = 0; }
    const top = PAD_TOP + line * lineHeight + CONTENT_TOP;
    const box = { l: PAD_LEFT + x, r: PAD_LEFT + x + w, t: top, b: top + CONTENT_H };
    charBox.push(box); lineOfChar.push(line);
    if (!/\s/.test(ch)) glyphs.push({ l: box.l, r: box.r, t: box.t + 2, b: box.b - 2 });
    x += w;
  }
  const bottom = PAD_TOP + (line + 1) * lineHeight + 16;
  return { glyphs, charBox, lineOfChar, bounds: { l: 3, r: PAD_LEFT + contentWidth + GUTTER - 3, t: 3, b: bottom - 3 } };
}
/** 文字片段 [start, end) 在每一行上的内容框（start/end 为字符下标，按 Array.from 计）。 */
function rectsOf(sheet: Sheet, start: number, end: number): Box[] {
  const byLine = new Map<number, Box>();
  for (let i = start; i < end; i++) {
    const b = sheet.charBox[i]!, line = sheet.lineOfChar[i], cur = byLine.get(line);
    byLine.set(line, cur ? { l: Math.min(cur.l, b.l), r: Math.max(cur.r, b.r), t: b.t, b: b.b } : { ...b });
  }
  return [...byLine.values()];
}
function caretRect(sheet: Sheet, at: number): Box[] {
  const b = sheet.charBox[at] ?? sheet.charBox[at - 1]!;
  const x = sheet.charBox[at] ? b.l : b.r;
  return [{ l: x, r: x, t: b.t, b: b.b }];
}
const measureInsert = (text: string, size: number) => ({ w: Array.from(text).length * size, h: size });

/** 断言硬门槛：编号 / 补写 / 勾叉不压字、不压笔画、互不重叠；返回编号的归属距离供进一步断言。 */
function assertClean(sheet: Sheet, result: LayoutResult, label: string) {
  const elements: { box: Box; owner: number; what: string }[] = [];
  for (const m of result.marks) {
    if (m.badge) elements.push({ box: m.badge, owner: m.id, what: "badge" });
    if (m.insert) elements.push({ box: m.insert.box, owner: m.id, what: "insert" });
    if (m.tick) elements.push({ box: m.tick.box, owner: m.id, what: "tick" });
  }
  const inside = (b: Box, [x, y]: [number, number]) => x > b.l + 1 && x < b.r - 1 && y > b.t + 1 && y < b.b - 1;
  const hit = (a: Box, b: Box) => a.l < b.r && a.r > b.l && a.t < b.b && a.b > b.t;
  elements.forEach((e, i) => {
    for (const g of sheet.glyphs) assert.ok(!hit(e.box, g), `${label}: 第 ${e.owner} 处的 ${e.what} 压字`);
    elements.forEach((f, k) => { if (k > i) assert.ok(!hit(e.box, f.box), `${label}: ${e.owner}.${e.what} 与 ${f.owner}.${f.what} 重叠`); });
    for (const m of result.marks) for (const s of m.strokes) for (const p of samplePoints(s, 3)) {
      assert.ok(!inside(e.box, p), `${label}: 第 ${e.owner} 处的 ${e.what} 压到第 ${m.id} 处的笔画`);
    }
    for (const m of result.marks) if (m.tick && !(m.id === e.owner && e.what === "tick")) for (const s of m.tick.strokes) for (const p of samplePoints(s, 3)) {
      assert.ok(!inside(e.box, p), `${label}: 第 ${e.owner} 处的 ${e.what} 压到第 ${m.id} 处的勾叉`);
    }
    assert.ok(e.box.l >= sheet.bounds.l && e.box.r <= sheet.bounds.r && e.box.t >= sheet.bounds.t && e.box.b <= sheet.bounds.b, `${label}: ${e.what} 出界`);
  });
}

/** 每个编号离自己的标记都比离别人的标记（含别人的编号）近，避免认错。 */
function assertBadgesBelong(result: LayoutResult, inputs: LayoutMarkInput[], label: string) {
  const geo = (m: LayoutResult["marks"][number], withBadge: boolean) => [
    ...inputs.find(i => i.id === m.id)!.rects.filter(r => r.r > r.l),
    ...m.strokes.flatMap(s => samplePoints(s, 3)).map(([x, y]) => ({ l: x, r: x, t: y, b: y })),
    ...(m.insert ? [m.insert.box] : []), ...(m.tick ? [m.tick.box] : []), ...(withBadge && m.badge ? [m.badge] : []),
  ];
  for (const m of result.marks) {
    if (!m.badge) continue;
    const dOwn = Math.min(...geo(m, false).map(g => boxDist(m.badge!, g)));
    const others = result.marks.filter(o => o !== m).flatMap(o => geo(o, true));
    if (!others.length) continue;
    const dOther = Math.min(...others.map(g => boxDist(m.badge!, g)));
    assert.ok(dOwn < dOther, `${label}: 第 ${m.id} 处的编号离自己 ${dOwn.toFixed(1)}px，离别人 ${dOther.toFixed(1)}px`);
  }
}

const ANSWER = Array.from("因为 Cu 的电子比较多。Zn²⁺ 是 3d¹⁰，全满了，所以没有颜色。Cu²⁺ 是 3d⁹，d 轨道有空位，电子可以在 d 轨道之间跃迁，吸收红光，所以看到蓝色。");
const find = (needle: string) => { const s = ANSWER.join(""); const i = s.indexOf(needle); assert.ok(i >= 0); return Array.from(s.slice(0, i)).length; };

function exampleMarks(sheet: Sheet): LayoutMarkInput[] {
  const span = (needle: string) => { const s = find(needle); return rectsOf(sheet, s, s + Array.from(needle).length); };
  return [
    { id: 1, kind: "cross", main: true, rects: span("Cu 的电子比较多") },
    { id: 2, kind: "circle", main: false, rects: span("有空位") },
    { id: 3, kind: "caret", main: false, rects: caretRect(sheet, find("电子可以在") + 5), insert: "被水分子分开的" },
    { id: 4, kind: "underline", main: false, rects: span("吸收红光，所以看到蓝色") },
  ];
}

for (const [label, width] of [["桌面", 640], ["手机", 300]] as const) {
  test(`批改落位：设计稿例子在${label}宽度下不压字、不丢标记、编号归属清楚`, () => {
    const sheet = typeset(ANSWER.join(""), width);
    const marks = exampleMarks(sheet);
    const result = layoutMarks({ glyphs: sheet.glyphs, bounds: sheet.bounds, marks, measureInsert });
    assert.deepEqual(result.lost, []);
    assertClean(sheet, result, label);
    const one = result.marks.find(m => m.id === 1)!;
    assert.ok(one.tick, "最要紧的那处有叉");
    assert.equal(one.strokeWidth, 3);
    const caret = marks.find(m => m.id === 3)!.rects[0].l;
    const ins = result.marks.find(m => m.id === 3)!.insert!;
    assert.ok(ins.box.l + 4 <= caret && caret <= ins.box.r - 4, "补写的字盖住插入点");
    // 编号离自己的标记比离别人的近，且贴得住（≤ 30px）
    assertBadgesBelong(result, marks, label);
    for (const m of result.marks) {
      const input = marks.find(i => i.id === m.id)!;
      const own = [...input.rects.filter(r => r.r > r.l), ...m.strokes.flatMap(s => samplePoints(s, 3)).map(([x, y]) => ({ l: x, r: x, t: y, b: y })), ...(m.insert ? [m.insert.box] : []), ...(m.tick ? [m.tick.box] : [])];
      const dOwn = Math.min(...own.map(g => boxDist(m.badge!, g)));
      assert.ok(dOwn <= 30, `${label}: 第 ${m.id} 处编号离自己 ${dOwn.toFixed(1)}px`);
    }
  });
}

test("批改落位：同样的输入得到同样的结果（重画不抖动）", () => {
  const sheet = typeset(ANSWER.join(""), 420);
  const input = { glyphs: sheet.glyphs, bounds: sheet.bounds, marks: exampleMarks(sheet), measureInsert, seed: 11 };
  assert.deepEqual(layoutMarks(input), layoutMarks(input));
});

test("批改落位：插入点附近放不下补写时退到老师的话里（只丢补写，不丢笔画和编号）", () => {
  const text = "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十";
  const sheet = typeset(text, 160);
  const marks: LayoutMarkInput[] = [
    { id: 1, kind: "caret", main: false, rects: caretRect(sheet, 3), insert: "这是一段很长很长很长很长的补写内容" },
  ];
  const result = layoutMarks({ glyphs: sheet.glyphs, bounds: sheet.bounds, marks, measureInsert });
  assert.deepEqual(result.lost, [{ id: 1, what: "insert" }]);
  assert.ok(result.marks[0].badge);
  assert.equal(result.marks[0].strokes.length, 1);
});

test("批改落位：随机作业 300 份，勾叉与编号零丢失、零遮挡", () => {
  const random = seededRandom(2026);
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(random() * xs.length)];
  const pool = Array.from("的了是在我有他这中大来上个国到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市眼体别处总才场师书比住员九笑性通目华报立马命张活难神数件安表原车白应路期叫死常提感金何更反合放做系计或司利受光王果亲界及今京务制解各任至清物台象记边共风战干接");
  const kinds: MarkKind[] = ["cross", "tick", "circle", "underline", "wavy", "caret"];
  let inserts = 0, insertLost = 0;
  for (let n = 0; n < 300; n++) {
    const len = 30 + Math.floor(random() * 70);
    const text = Array.from({ length: len }, () => (random() < 0.15 ? pick(["a", "x", "2", "+", "=", " "]) : pick(pool))).join("");
    const sheet = typeset(text, pick([300, 420, 640]));
    const count = 1 + Math.floor(random() * 4);
    const marks: LayoutMarkInput[] = [];
    let cursor = 0;
    for (let id = 1; id <= count; id++) {
      const start = cursor + Math.floor(random() * Math.max(1, (len - cursor) / (count - id + 2)));
      const size = 2 + Math.floor(random() * 6);
      if (start + size >= len) break;
      cursor = start + size + 1;
      const kind = pick(kinds);
      marks.push(kind === "caret"
        ? { id, kind, main: id === 1, rects: caretRect(sheet, start), insert: Array.from({ length: 2 + Math.floor(random() * 6) }, () => pick(pool)).join("") }
        : { id, kind, main: id === 1, rects: rectsOf(sheet, start, start + size) });
    }
    if (!marks.length) continue;
    const result = layoutMarks({ glyphs: sheet.glyphs, bounds: sheet.bounds, marks, measureInsert, seed: n });
    assert.deepEqual(result.lost.filter(l => l.what !== "insert"), [], `第 ${n} 份：${JSON.stringify(result.lost)}`);
    assertClean(sheet, result, `第 ${n} 份`);
    assertBadgesBelong(result, marks, `第 ${n} 份`);
    for (const m of marks) if (m.kind === "caret") {
      const placedInsert = result.marks.find(o => o.id === m.id)!.insert;
      if (placedInsert) assert.ok(placedInsert.box.l + 4 <= m.rects[0].l && m.rects[0].l <= placedInsert.box.r - 4, `第 ${n} 份：补写没对准插入点`);
    }
    inserts += marks.filter(m => m.kind === "caret").length;
    insertLost += result.lost.filter(l => l.what === "insert").length;
  }
  assert.ok(insertLost <= inserts * 0.1, `补写退回老师的话里的比例过高：${insertLost}/${inserts}`);
});

test("批改落位：编号不贴着别人的标记（圈的词后面紧跟补写时，圈的编号不能挨着补写）", () => {
  const text = "一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉";
  const sheet = typeset(text, 160);
  const marks: LayoutMarkInput[] = [
    { id: 1, kind: "circle", main: false, rects: rectsOf(sheet, 10, 13) },
    { id: 2, kind: "caret", main: false, rects: caretRect(sheet, 13), insert: "补写四字" },
  ];
  const result = layoutMarks({ glyphs: sheet.glyphs, bounds: sheet.bounds, marks, measureInsert });
  assert.deepEqual(result.lost, []);
  assertClean(sheet, result, "相邻");
  const circleBadge = result.marks[0].badge!, insert = result.marks[1].insert!.box, caretBadge = result.marks[1].badge!;
  assert.ok(boxDist(circleBadge, insert) >= 14, `圈的编号离补写只有 ${boxDist(circleBadge, insert).toFixed(1)}px`);
  assert.ok(boxDist(caretBadge, result.marks[0].badge!) >= 14, "两个编号挨在一起");
  assertBadgesBelong(result, marks, "相邻");
});

test("批改落位：上一行下划线正压在插入点上方时，补写缩小字号放进行间，不丢（#299 后宽屏化学例回归）", () => {
  const text = "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十";
  const sheet = typeset(text, 160, 44); // 行距略紧：15px 补写放不下
  const marks: LayoutMarkInput[] = [
    { id: 1, kind: "underline", main: true, rects: rectsOf(sheet, 0, 10) },
    { id: 2, kind: "caret", main: false, rects: caretRect(sheet, 12), insert: "被水分子分开的" },
  ];
  const result = layoutMarks({ glyphs: sheet.glyphs, bounds: sheet.bounds, marks, measureInsert });
  assert.deepEqual(result.lost, []);
  assert.equal(result.marks[1].insert?.fontSize, 13);
  assertClean(sheet, result, "下划线上方补写");
});
