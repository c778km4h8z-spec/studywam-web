import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getStudySystemPrompt } from "../cloudflare/compat/_lib/study-prompts.js";

// G1 第 2 批：查找错题提示词整理成「共用规则 + 学科要点」后，输出必须逐字不变。
// 快照是整理之前从 getStudySystemPrompt(subject, "batch_check") 直接存下的原文
// （test/fixtures/batch-check-prompts/<学科>.txt）；SHA-256 另存一份，防止有人连快照一起改。
// 这是纯 JSON 协议提示词，不受学习阶段、diagram 选项影响，这里把已有参数组合全部覆盖一遍。

const SUBJECTS = ["math", "chemistry", "physics", "biology", "general"] as const;

const SNAPSHOT_SHA256: Record<(typeof SUBJECTS)[number], { sha256: string; length: number }> = {
  math: { sha256: "cc24c0632cb1bf30fb17968c03ed22649acbc04104c080ffd33c133ebc9575da", length: 1761 },
  chemistry: { sha256: "82bced00e764e073c1b68632f3d357ec3a73bcb5c405dd20c8402733b2274d17", length: 1777 },
  physics: { sha256: "284dc4b5df8e528ce3da27d3de34c5c0d85f89bd91cdeb9fd724e05613541146", length: 1786 },
  biology: { sha256: "5616b2399c2095318453309dd3f6d9fbdefc80e1046d7c11e2cf87c2ae4d42b5", length: 1789 },
  general: { sha256: "256e7d4a94fdf723772f2d0e06c787d6a883242030187f0ea83aeab0590b0d07", length: 1883 },
};

const fixture = (subject: string) =>
  readFileSync(new URL(`./fixtures/batch-check-prompts/${subject}.txt`, import.meta.url), "utf8");

const STAGES: unknown[] = [undefined, null, "", "primary", "middle", "high", "university", "bogus"];
const DIAGRAM_OPTIONS: Array<Record<string, unknown>> = [
  {},
  { diagramsEnabled: true },
  { diagramsEnabled: false },
  { diagramsEnabled: true, locale: "en" },
  { locale: "zh" },
];

function firstDifference(actual: string, expected: string): string {
  const max = Math.min(actual.length, expected.length);
  let i = 0;
  while (i < max && actual[i] === expected[i]) i += 1;
  return `第 ${i} 个字符起不同；期望「${expected.slice(i, i + 40)}」，实际「${actual.slice(i, i + 40)}」`;
}

for (const subject of SUBJECTS) {
  test(`${subject} 查找错题提示词与整理前的快照逐字相同`, () => {
    const expected = fixture(subject);
    const actual = getStudySystemPrompt(subject, "batch_check") as string;
    assert.equal(actual, expected, firstDifference(String(actual), expected));
  });

  test(`${subject} 快照文件的 SHA-256 与长度没被改动`, () => {
    const expected = fixture(subject);
    assert.equal(expected.length, SNAPSHOT_SHA256[subject].length);
    assert.equal(createHash("sha256").update(expected).digest("hex"), SNAPSHOT_SHA256[subject].sha256);
  });

  test(`${subject} 查找错题提示词不随学习阶段与 diagram 选项变化`, () => {
    const expected = fixture(subject);
    for (const stage of STAGES) {
      for (const options of DIAGRAM_OPTIONS) {
        const actual = getStudySystemPrompt(subject, "batch_check", stage as never, options as never) as string;
        assert.equal(actual, expected, `stage=${String(stage)} options=${JSON.stringify(options)}：${firstDifference(String(actual), expected)}`);
      }
    }
  });
}

test("五份查找错题提示词都保持 JSON 协议的关键字段与结构示例", () => {
  for (const subject of SUBJECTS) {
    const prompt = getStudySystemPrompt(subject, "batch_check") as string;
    for (const token of ["issues", "unreadable", "imageIndex", "confidence", "errorType", "transcript", "hasFigure", "allClear", "status=complete", "status=partial"]) {
      assert.ok(prompt.includes(token), `${subject} 缺少 ${token}`);
    }
    assert.ok(!prompt.includes("## 身份与内部设置"), `${subject} 查找错题不应带身份规则`);
  }
});
