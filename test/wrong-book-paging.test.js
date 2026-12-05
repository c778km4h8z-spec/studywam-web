import test from "node:test";
import assert from "node:assert/strict";
import { clampPage, pageCountFor, parsePageInput, sliceForPage } from "../src/ui/paging.ts";
import {
  INITIAL_STATUS_PHRASE,
  STATUS_PHASE_PHRASES,
  phaseForBatchCheckStatus,
  phaseForStudyProgress,
  statusPhraseFor,
} from "../src/ui/statusPhrases.ts";
import { statusCopy } from "../src/copy/status.ts";

const list = (n) => Array.from({ length: n }, (_, index) => index + 1);

test("空列表也有第 1 页，不会算出 0 页", () => {
  assert.equal(pageCountFor(0, 10), 1);
  assert.equal(pageCountFor(-3, 10), 1);
  assert.equal(pageCountFor(Number.NaN, 10), 1);
});

test("整除时不会多出一个空页", () => {
  assert.equal(pageCountFor(20, 10), 2);
  assert.equal(pageCountFor(21, 10), 3);
  assert.equal(pageCountFor(1, 10), 1);
});

test("页码越界一律夹回范围内", () => {
  assert.equal(clampPage(0, 5), 1);
  assert.equal(clampPage(-4, 5), 1);
  assert.equal(clampPage(99, 5), 5);
  assert.equal(clampPage(Number.NaN, 5), 1);
  assert.equal(clampPage(3.7, 5), 3);
});

test("最后一页只取剩下的几条", () => {
  assert.deepEqual(sliceForPage(list(12), 2, 10), [11, 12]);
  assert.deepEqual(sliceForPage(list(20), 2, 10), list(20).slice(10));
});

// 删题、复习完成都会让列表变短，末页可能整页消失；这时不该显示空列表。
test("停留在已消失的页码上时，取到的是最后一页而不是空数组", () => {
  assert.deepEqual(sliceForPage(list(12), 5, 10), [11, 12]);
  assert.deepEqual(sliceForPage([], 3, 10), []);
});

test("页码输入框：认不出数字就不翻页，超出范围夹紧", () => {
  assert.equal(parsePageInput("", 5), null);
  assert.equal(parsePageInput("   ", 5), null);
  assert.equal(parsePageInput("abc", 5), null);
  assert.equal(parsePageInput(null, 5), null);
  assert.equal(parsePageInput(" 3 ", 5), 3);
  assert.equal(parsePageInput("0", 5), 1);
  assert.equal(parsePageInput("-2", 5), 1);
  assert.equal(parsePageInput("99", 5), 5);
});

test("思考状态由真实阶段选择；读图以外的等待用短词", () => {
  assert.equal(INITIAL_STATUS_PHRASE, "思考中");
  assert.equal(statusPhraseFor("solve", "reading"), "正在读你发的图…");
  // 读图以外的等待只说「在动脑」：短词表里挑，不再按阶段编造过程（P6）。
  assert.ok(statusCopy.shortWords.includes(statusPhraseFor("solve", "reasoning")));
  assert.notEqual(statusPhraseFor("solve", "reading"), statusPhraseFor("solve", "reasoning"));
  // 同一阶段有多种说法，换一次请求换一种。
  assert.notEqual(statusPhraseFor("solve", "reasoning", 1), statusPhraseFor("solve", "reasoning", 0));
  assert.equal(statusPhraseFor("solve", "reasoning", 999999), statusPhraseFor("solve", "reasoning", 999999));
  // 闲聊不能冒出题目语境的措辞
  for (const phrases of Object.values(STATUS_PHASE_PHRASES.chat)) {
    for (const phrase of phrases) assert.ok(!phrase.includes("题目"), `闲聊文案带了题目语境：${phrase}`);
  }
  assert.equal(phaseForStudyProgress("submitting", { hasImages: true }), "reading");
  assert.equal(phaseForStudyProgress("running", { hasImages: true }), "reasoning");
  assert.equal(phaseForStudyProgress("succeeded"), "composing");
  assert.equal(phaseForBatchCheckStatus({ status: "queued" }), "queued");
  assert.equal(phaseForBatchCheckStatus({ status: "running" }), "reading");
  assert.equal(
    phaseForBatchCheckStatus({ status: "running", providerStartedAt: "now" }),
    "checking",
  );
  assert.equal(
    phaseForBatchCheckStatus({ status: "running", providerStartedAt: "now", providerCompletedAt: "later" }),
    "finalizing",
  );
});

test("每个页面词池都有确定性的阶段文案和安全回退", () => {
  const banned = ["宕机", "摆烂", "崩了", "死机", "罢工", "躺平"];
  for (const pool of Object.keys(STATUS_PHASE_PHRASES)) {
    const phases = STATUS_PHASE_PHRASES[pool];
    assert.ok(Object.keys(phases).length > 0, `缺少阶段 ${pool}`);
    for (const phrases of Object.values(phases)) {
      assert.ok(Array.isArray(phrases) && phrases.length > 0, `${pool} 阶段没有可用说法`);
      for (const phrase of phrases) {
        assert.ok(typeof phrase === "string" && phrase.length <= 40, `${pool} 阶段文案过长`);
        for (const word of banned) assert.ok(!phrase.includes(word), `${pool} 出现故障文案：${phrase}`);
      }
      assert.equal(new Set(phrases).size, phrases.length, `${pool} 同一阶段有重复说法`);
    }
    assert.equal(typeof statusPhraseFor(pool, "unknown-phase"), "string");
  }
});
