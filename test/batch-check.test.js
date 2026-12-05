import test from "node:test";
import assert from "node:assert/strict";
import {
  BATCH_CHECK_FEEDBACK_STORAGE_KEY,
  parseBatchCheckResult,
  recordBatchCheckFeedback,
} from "../src/solve/batchCheck.ts";

test("批量找错题清单会解析题号、判定并按题号排序", () => {
  const result = parseBatchCheckResult(
    "第 9 题：不太确定\n第 3 题 可能有问题\n第 7 题可能有问题\n其余看起来没问题"
  );

  assert.deepEqual(result.issues, [
    { imageIndex: 1, number: 3, status: "problem", confidence: "image_affected", errorType: "other", transcript: "", hasFigure: true },
    { imageIndex: 1, number: 7, status: "problem", confidence: "image_affected", errorType: "other", transcript: "", hasFigure: true },
  ]);
  assert.deepEqual(result.unreadable, [{
    imageIndex: 1,
    number: 9,
    status: "unreadable",
    reason: "other_visibility_issue",
    message: "图片质量不足，无法可靠判断这道题，请重新拍清楚后再试",
  }]);
  assert.equal(result.hasRemainder, false);
  assert.equal(result.complete, false);
  assert.equal(result.parseFailureCode, null);
  assert.equal(result.parseFailed, false);
});

test("批量找错题整页无明显错误时只返回全对状态", () => {
  const result = parseBatchCheckResult("这一页看起来都做对了");
  assert.equal(result.allClear, true);
  assert.deepEqual(result.issues, []);
  assert.equal(result.parseFailureCode, null);
  assert.equal(result.parseFailed, false);
});

test("冲突判定和无编号文本按保守方式处理", () => {
  const conflict = parseBatchCheckResult("第 3 题可能有问题\n第3题不太确定");
  assert.deepEqual(conflict.issues, []);
  assert.deepEqual(conflict.unreadable, [{
    imageIndex: 1,
    number: 3,
    status: "unreadable",
    reason: "other_visibility_issue",
    message: "图片质量不足，无法可靠判断这道题，请重新拍清楚后再试",
  }]);

  const contradictory = parseBatchCheckResult("第 4 题可能有问题\n这一页看起来都做对了");
  assert.equal(contradictory.allClear, false);
  assert.deepEqual(contradictory.issues, [{
    imageIndex: 1,
    number: 4,
    status: "problem",
    confidence: "image_affected",
    errorType: "other",
    transcript: "",
    hasFigure: true,
  }]);

  const failed = parseBatchCheckResult("有几道题需要再看一下，但暂时无法定位");
  assert.equal(failed.parseFailureCode, "legacy_unrecognized");
  assert.equal(failed.parseFailed, true);

  const negatedAllClear = parseBatchCheckResult("看不清，不能说都做对了");
  assert.equal(negatedAllClear.allClear, false);
  assert.equal(negatedAllClear.parseFailureCode, "legacy_unrecognized");
  assert.equal(negatedAllClear.parseFailed, true);
});

test("结构化清单解析转录和图形标记，并保留多张图片中相同题号的归属", () => {
  const result = parseBatchCheckResult(
    {
      status: "complete",
      issues: [
        {
          imageIndex: 1,
          number: 3,
          status: "problem",
          transcript: "题目：解方程；学生作答：x = 2",
          hasFigure: false,
        },
      ],
      unreadable: [{
        imageIndex: 2,
        number: 3,
        status: "unreadable",
        reason: "figure_unclear",
        message: "电路图看不清，无法判断答案是否正确",
      }],
      allClear: false,
    },
    { imageCount: 2 }
  );

  assert.equal(result.parseFailed, false);
  assert.equal(result.parseFailureCode, null);
  assert.equal(result.complete, false);
  assert.deepEqual(result.issues, [{
    imageIndex: 1,
    number: 3,
    status: "problem",
    confidence: "image_affected",
    errorType: "other",
    transcript: "题目：解方程；学生作答：x = 2",
    hasFigure: false,
  }]);
  assert.deepEqual(result.unreadable, [{
    imageIndex: 2,
    number: 3,
    status: "unreadable",
    reason: "figure_unclear",
    message: "电路图看不清，无法判断答案是否正确",
  }]);
});

test("原始结构化格式缺少必需转录时拒绝展示为可点击问题", () => {
  const result = parseBatchCheckResult({
    status: "complete",
    issues: [{ imageIndex: 1, number: 6, status: "problem" }],
    allClear: false,
  });

  assert.equal(result.parseFailed, true);
  assert.equal(result.parseFailureCode, "issue_transcript_missing");
  assert.deepEqual(result.issues, []);
});

test("服务端已解析的清单可在浏览器端再次校验且不丢转录", () => {
  const result = parseBatchCheckResult({
    rawText: '{"status":"complete"}',
    issues: [{
      imageIndex: 2,
      number: 3,
      status: "problem",
      transcript: "题目：求电阻；学生作答：2Ω",
      hasFigure: false,
    }],
    allClear: false,
    hasRemainder: true,
    parseFailed: false,
    complete: true,
    imageCount: 2,
  });

  assert.equal(result.parseFailed, false);
  assert.equal(result.parseFailureCode, null);
  assert.equal(result.complete, true);
  assert.equal(result.imageCount, 2);
  assert.deepEqual(result.issues, [{
    imageIndex: 2,
    number: 3,
    status: "problem",
    confidence: "image_affected",
    errorType: "other",
    transcript: "题目：求电阻；学生作答：2Ω",
    hasFigure: false,
  }]);
});

test("结构化清单拒绝矛盾或越界数据，并保留明确的部分结果", () => {
  const contradictory = parseBatchCheckResult(
    {
      status: "complete",
      issues: [{ imageIndex: 1, number: 2, status: "problem" }],
      allClear: true,
    },
    { imageCount: 1 }
  );
  assert.equal(contradictory.parseFailed, true);
  assert.equal(contradictory.parseFailureCode, "issue_transcript_missing");

  const partial = parseBatchCheckResult(
    {
      status: "partial",
      issues: [{ imageIndex: 2, number: 7, status: "uncertain" }],
      allClear: false,
    },
    { imageCount: 2 }
  );
  assert.equal(partial.parseFailed, false);
  assert.equal(partial.parseFailureCode, null);
  assert.equal(partial.complete, false);
  assert.equal(partial.allClear, false);
  assert.deepEqual(partial.issues, []);
  assert.deepEqual(partial.unreadable, [{
    imageIndex: 2,
    number: 7,
    status: "unreadable",
    reason: "other_visibility_issue",
    message: "图片质量不足，无法可靠判断这道题，请重新拍清楚后再试",
  }]);
});

test("status=partial 但 unreadable 为空是被截断的半截清单，整次解析失败", () => {
  const issue = { imageIndex: 1, number: 3, status: "problem", transcript: "题目：解方程；学生作答：x = 3" };
  for (const value of [
    { status: "partial", issues: [issue], allClear: false },
    { status: "partial", issues: [issue], unreadable: [], allClear: false },
    { status: "partial", issues: [], unreadable: [], allClear: false },
  ]) {
    const result = parseBatchCheckResult(value, { imageCount: 1 });
    assert.equal(result.parseFailed, true);
    assert.equal(result.parseFailureCode, "partial_without_unreadable");
  }
  // 写明哪些题看不清的 partial，以及 complete，仍是完整清单。
  const named = parseBatchCheckResult({
    status: "partial",
    issues: [issue],
    unreadable: [{ imageIndex: 1, number: 4, status: "unreadable", reason: "handwriting_unclear", message: "看不清" }],
    allClear: false,
  }, { imageCount: 1 });
  assert.equal(named.parseFailed, false);
  assert.equal(parseBatchCheckResult({ status: "complete", issues: [issue], allClear: false }, { imageCount: 1 }).parseFailed, false);
  // 服务端已解析并保存过的形状不重新判定：旧任务里存下的结果仍按原样读回。
  const stored = parseBatchCheckResult({ ...named, unreadable: [], complete: false, parseFailed: false }, { imageCount: 1 });
  assert.equal(stored.parseFailed, false);
});

test("结构化解析会为常见协议失败返回稳定的 parseFailureCode", () => {
  const cases = [
    [
      { status: "finished", issues: [], allClear: false },
      "status_invalid",
    ],
    [
      { status: "partial", issues: null, allClear: false },
      "issues_not_array",
    ],
    [
      { status: "partial", issues: [], unreadable: {}, allClear: false },
      "unreadable_not_array",
    ],
    [
      { status: "partial", issues: [null], allClear: false },
      "item_not_object",
    ],
    [
      { status: "partial", issues: [{ imageIndex: 1, number: 1 }], allClear: false },
      "item_status_invalid",
    ],
    [
      { status: "partial", issues: [{ status: "problem", imageIndex: 1 }], allClear: false },
      "issue_number_invalid",
    ],
    [
      {
        status: "partial",
        issues: [{ status: "problem", number: 1, imageIndex: 2, transcript: "题目与作答" }],
        allClear: false,
      },
      "issue_image_index_invalid",
    ],
    [
      {
        status: "complete",
        issues: [{ status: "problem", number: 1, imageIndex: 1, transcript: "题目与作答" }],
        allClear: true,
      },
      "all_clear_conflict",
    ],
    [
      { status: "complete", issues: [], allClear: false },
      "complete_all_clear_missing",
    ],
    [
      {
        complete: true,
        parseFailed: true,
        issues: [],
        unreadable: [],
        allClear: false,
        imageCount: 1,
      },
      "server_parse_failed",
    ],
  ];

  for (const [value, expected] of cases) {
    const result = parseBatchCheckResult(value);
    assert.equal(result.parseFailureCode, expected);
    assert.equal(result.parseFailed, true);
  }
});

test("明确错误与不可判断题目分开，且不可判断题目不会升级为明确错误", () => {
  const result = parseBatchCheckResult({
    status: "partial",
    issues: [{
      imageIndex: 1,
      number: 3,
      status: "problem",
      transcript: "题目：解方程；学生作答：x = 2",
      hasFigure: false,
    }],
    unreadable: [{
      imageIndex: 1,
      number: 10,
      status: "unreadable",
      reason: "handwriting_unclear",
      message: "部分字迹看不清，无法判断答案是否正确",
    }],
    allClear: false,
  });

  assert.equal(result.issues.length, 1);
  assert.equal(result.parseFailureCode, null);
  assert.equal(result.issues[0].number, 3);
  assert.equal(result.unreadable.length, 1);
  assert.equal(result.unreadable[0].number, 10);
  assert.match(result.unreadable[0].message, /字迹看不清/);
});

test("confidence 和 errorType 会按模型输出保留，缺字段时回落到最保守的默认值", () => {
  const result = parseBatchCheckResult({
    status: "complete",
    issues: [
      {
        imageIndex: 1,
        number: 2,
        status: "problem",
        confidence: "image_affected",
        errorType: "calculation",
        transcript: "题目：算面积；学生作答：12",
        hasFigure: false,
      },
      {
        imageIndex: 1,
        number: 5,
        status: "problem",
        confidence: "certain",
        errorType: "unit_format",
        transcript: "题目：求速度；学生作答：5",
        hasFigure: false,
      },
      // 没写这两个字段的旧格式项：必须保守降级，也不能凭空编一个错误类型。
      { imageIndex: 1, number: 8, status: "problem", transcript: "题目与作答可读", hasFigure: true },
    ],
    allClear: false,
  });

  assert.equal(result.parseFailed, false);
  assert.equal(result.parseFailureCode, null);
  assert.deepEqual(
    result.issues.map((issue) => [issue.number, issue.confidence, issue.errorType]),
    [
      [2, "image_affected", "calculation"],
      [5, "certain", "unit_format"],
      [8, "image_affected", "other"],
    ]
  );
});

test("同一道题被重复标注且说法不一致时，一律降到更保守的一档", () => {
  const result = parseBatchCheckResult({
    status: "complete",
    issues: [
      {
        imageIndex: 1,
        number: 4,
        status: "problem",
        confidence: "certain",
        errorType: "other",
        transcript: "题目：解不等式；学生作答：x > 3",
        hasFigure: false,
      },
      {
        imageIndex: 1,
        number: 4,
        status: "problem",
        confidence: "image_affected",
        errorType: "concept",
        transcript: "题目：解不等式；学生作答：x > 3",
        hasFigure: false,
      },
    ],
    allClear: false,
  });

  assert.equal(result.issues.length, 1);
  // 只要有一次说图片影响了判断，就不能再当成确定做错。
  assert.equal(result.issues[0].confidence, "image_affected");
  // other 信息量最低，具体分类要保住。
  assert.equal(result.issues[0].errorType, "concept");
});

test("未登记的 errorType 或 confidence 取值不会被原样透传给界面", () => {
  const result = parseBatchCheckResult({
    status: "complete",
    issues: [{
      imageIndex: 1,
      number: 1,
      status: "problem",
      confidence: "非常确定",
      errorType: "抄错题了",
      transcript: "题目：化简；学生作答：2a",
      hasFigure: false,
    }],
    allClear: false,
  });

  assert.equal(result.issues[0].confidence, "image_affected");
  assert.equal(result.issues[0].errorType, "other");
});

test("都没错反馈会写入本地日志并限制日志长度", () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
  };

  for (let index = 0; index < 105; index += 1) {
    assert.equal(recordBatchCheckFeedback({
      subject: "math",
      imageCount: 1,
      issueCount: 0,
      createdAt: `2026-09-04T00:00:${String(index).padStart(2, "0")}Z`,
    }, storage), true);
  }

  const logs = JSON.parse(values.get(BATCH_CHECK_FEEDBACK_STORAGE_KEY));
  assert.equal(logs.length, 100);
  assert.equal(logs[0].createdAt, "2026-09-04T00:00:05Z");
  assert.equal(logs.at(-1).type, "all_clear_confirmed");
});

test("模型输出模仿服务端已解析的形状时不能跳过 status 校验；旧格式截断的半截清单整次失败", () => {
  const imitation = JSON.stringify({ complete: true, parseFailed: false, issues: [], unreadable: [], allClear: true });
  const fromModel = parseBatchCheckResult(imitation, { imageCount: 1 });
  assert.equal(fromModel.parseFailed, true);
  assert.equal(fromModel.parseFailureCode, "status_invalid");

  const cutOff = parseBatchCheckResult("第2题：可能有问题\n第5题：可能有问题", { imageCount: 1 });
  assert.equal(cutOff.parseFailed, true);
  assert.equal(cutOff.parseFailureCode, "legacy_incomplete");

  const finished = parseBatchCheckResult("第2题：可能有问题\n其余看起来没问题", { imageCount: 1 });
  assert.equal(finished.parseFailed, false);
  assert.equal(finished.complete, true);
});
