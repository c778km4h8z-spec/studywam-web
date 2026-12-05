import test from "node:test";
import assert from "node:assert/strict";
import {
  WRONG_BOOK_TITLE_MAX_LENGTH,
  fallbackWrongBookTitle,
  normalizeWrongBookTitle,
  wrongBookProblemNeedsPreview,
  wrongBookTitleFor,
} from "../src/wrongBook/wrongBookTitle.ts";

test("错题名称支持用户自定义，并对旧记录回退到题目文字", () => {
  assert.equal(wrongBookTitleFor({ title: "  期末复习  ", problem: "原题目" }), "期末复习");
  assert.equal(wrongBookTitleFor({ problem: "原题目" }), "原题目");
  assert.equal(wrongBookTitleFor({}), "未命名错题");
  assert.equal(wrongBookProblemNeedsPreview({ title: "别名", problem: "原题目" }), true);
  assert.equal(wrongBookProblemNeedsPreview({ problem: "原题目" }), false);
});

test("错题名称会折叠空白并按字符数截断，不切断中文字符", () => {
  const longName = "一".repeat(WRONG_BOOK_TITLE_MAX_LENGTH + 5);
  assert.equal(normalizeWrongBookTitle("  代\n数   复习  "), "代 数 复习");
  assert.equal(Array.from(normalizeWrongBookTitle(longName)).length, WRONG_BOOK_TITLE_MAX_LENGTH);
  assert.equal(
    fallbackWrongBookTitle(longName),
    `${"一".repeat(WRONG_BOOK_TITLE_MAX_LENGTH - 1)}…`,
  );
});
