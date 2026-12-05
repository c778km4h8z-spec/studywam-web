import test from "node:test";
import assert from "node:assert/strict";
import { registeredCopies } from "../shared/i18n.ts";
import { CARD_SUBJECTS } from "../shared/cardGeneration.ts";
import { CATEGORIES, FLASHCARD_SUBJECTS, SUBJECTS, UNCLASSIFIED_TOPIC, UNFILLED_REASON } from "../src/study/subjects.ts";
import { displayTerm } from "../src/i18n/terms.ts";
import "../src/copy/studyTerms.ts";

const storedTerms = [
  ...CATEGORIES,
  UNCLASSIFIED_TOPIC,
  UNFILLED_REASON,
  ...CARD_SUBJECTS,
  ...FLASHCARD_SUBJECTS,
  ...Object.values(SUBJECTS).flatMap((subject) => [subject.label, ...subject.baseChapters]),
];

test("每个存进数据的中文标识符都有英文显示名（新增章节、错因、学科时必须补）", () => {
  const pair = registeredCopies().get("studyTerms");
  assert.ok(pair, "studyTerms 没有登记");
  const en = pair.en as Record<string, string>;
  const missing = [...new Set(storedTerms)].filter((term) => !Object.hasOwn(en, term));
  assert.deepEqual(missing, [], `这些存储值没有英文显示名，请在 src/copy/studyTerms.ts 补上：${missing.join("、")}`);
});

test("displayTerm 只改显示：中文界面原样返回，不认识的值原样返回", () => {
  for (const term of storedTerms) assert.equal(displayTerm(term), term);
  assert.equal(displayTerm("我自己起的书名"), "我自己起的书名");
  assert.equal(displayTerm(undefined), "");
  assert.equal(displayTerm("toString"), "toString");
});
