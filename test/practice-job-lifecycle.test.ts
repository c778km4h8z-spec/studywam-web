import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  applyClearQuestions,
  decorateJobs,
  entryImages,
  questionKey,
  questionStem,
  reconcileReplacePending,
  removeQuestionRefs,
  shouldKeepPolling,
  updateJobQuestion,
  type PracticeJob,
} from "../src/wrongBook/practiceJobs.ts";

const read = (relative: string) => readFile(new URL(relative, import.meta.url), "utf8");

/** 结构断言只看代码，注释里出现的写法不算数。 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function job(overrides: Partial<PracticeJob> = {}): PracticeJob {
  return {
    id: "job-1",
    status: "succeeded",
    subject: "数学",
    questions: [
      { stem: "求 x", answer: "2" },
      { stem: "求 y", answer: "3" },
    ],
    ...overrides,
  };
}

test("出题任务从服务端列表恢复：补上稳定 key，失败任务不会被当成有题可用", () => {
  const jobs = decorateJobs([
    job(),
    job({ id: "job-2", status: "running", questions: [] }),
    job({ id: "job-3", status: "failed", questions: [] }),
    // 已结算但一道题都没剩下的任务不再占位。
    job({ id: "job-4", status: "succeeded", questions: [] }),
  ]);

  assert.deepEqual(jobs.map((item) => item.id), ["job-1", "job-2", "job-3"]);
  assert.deepEqual(jobs[0].questions.map((question) => question.__sourceIndex), [0, 1]);
  assert.equal(questionKey(jobs[0], jobs[0].questions[0], 0), "job-1:0");
  // 位置换了也不会换 key：__sourceIndex 记住了它原来在这一批里的位置。
  assert.equal(questionKey(jobs[0], jobs[0].questions[1], 0), "job-1:1");
});

test("恢复后的题目上限按已交付顺序截断，正在跑的任务不占配额", () => {
  const many = Array.from({ length: 12 }, (_, index) => job({
    id: `job-${index}`,
    questions: [{ stem: `第 ${index} 题` }, { stem: `第 ${index} 题 B` }],
  }));
  const jobs = decorateJobs([job({ id: "running", status: "running", questions: [] }), ...many]);
  const delivered = jobs
    .filter((item) => item.status === "succeeded")
    .reduce((sum, item) => sum + item.questions.length, 0);

  assert.equal(delivered, 20);
  assert.equal(jobs[0].id, "running");
});

test("轮询只在还有未完成任务或未确认换题时继续，其余情况停表", () => {
  const idle = decorateJobs([job()]);
  assert.equal(shouldKeepPolling(idle, {}), false);
  assert.equal(shouldKeepPolling(decorateJobs([job({ status: "queued" })]), {}), true);
  assert.equal(shouldKeepPolling(decorateJobs([job({ status: "running" })]), {}), true);
  assert.equal(shouldKeepPolling(idle, { "job-1:0": { operationId: "op-1", oldStem: "求 x" } }), true);
  // 失败是终态，不必再问。
  assert.equal(shouldKeepPolling(decorateJobs([job({ status: "failed", questions: [] })]), {}), false);
});

test("换题恢复：题面已经换过、题目已不在、服务端判失败，三种都不再显示为进行中", () => {
  const jobs = decorateJobs([job()]);
  const pending = {
    "job-1:0": { operationId: "op-running", oldStem: "求 x" },
    "job-1:1": { operationId: "op-failed", oldStem: "求 y" },
    "job-1:9": { operationId: "op-gone", oldStem: "已经不存在的题" },
  };

  const reconciled = reconcileReplacePending(pending, jobs, [
    { id: "op-failed", status: "failed", note: "换题失败，原题没有变化；本次不扣量" },
  ]);

  assert.deepEqual(Object.keys(reconciled.pending), ["job-1:0"]);
  assert.equal(reconciled.failedNote, "换题失败，原题没有变化；本次不扣量");

  // 新题回来之后题面变了，pending 自然结束，不需要额外的成功信号。
  const replaced = decorateJobs([job({ questions: [{ stem: "换过的新题" }, { stem: "求 y" }] })]);
  const afterReplace = reconcileReplacePending(
    { "job-1:0": { operationId: "op-running", oldStem: "求 x" } },
    replaced,
    null,
  );
  assert.deepEqual(afterReplace.pending, {});
  assert.equal(afterReplace.failedNote, "");
});

test("加入错题本会把 entry id 记在生成题上，重复同步是幂等的", () => {
  const jobs = decorateJobs([job()]);
  const key = questionKey(jobs[0], jobs[0].questions[0], 0);
  const once = updateJobQuestion(jobs, "job-1", key, { generatedId: key, wrongBookEntryId: "entry-9" });
  const twice = updateJobQuestion(once, "job-1", key, { generatedId: key, wrongBookEntryId: "entry-9" });

  assert.equal(once[0].questions[0].wrongBookEntryId, "entry-9");
  assert.deepEqual(twice, once);
  // 同一批里的其它题不受影响。
  assert.equal(once[0].questions[1].wrongBookEntryId, undefined);
});

test("删除生成题只删指定的那几道，删空的已结算任务整条消失", () => {
  const jobs = decorateJobs([job(), job({ id: "job-2" })]);
  const remaining = removeQuestionRefs(jobs, [
    { jobId: "job-1", questionKey: "job-1:0" },
    { jobId: "job-2", questionKey: "job-2:0" },
    { jobId: "job-2", questionKey: "job-2:1" },
  ]);

  assert.deepEqual(remaining.map((item) => item.id), ["job-1"]);
  assert.deepEqual(remaining[0].questions.map(questionStem), ["求 y"]);
});

test("清理未加入错题本的题不会碰已加入的；清空记录保留仍在跑的任务", () => {
  const jobs = decorateJobs([
    job({ questions: [{ stem: "已加入", wrongBookEntryId: "entry-1" }, { stem: "没加入" }] }),
    job({ id: "job-2", questions: [{ stem: "都没加入" }] }),
    job({ id: "job-3", status: "running", questions: [] }),
  ]);

  const cleaned = applyClearQuestions(jobs, true);
  assert.deepEqual(cleaned.map((item) => item.id), ["job-1", "job-3"]);
  assert.deepEqual(cleaned[0].questions.map(questionStem), ["已加入"]);

  const clearedAll = applyClearQuestions(jobs, false);
  assert.deepEqual(clearedAll.map((item) => item.id), ["job-3"]);
});

test("出题来源的图片按新旧两种字段读取", () => {
  assert.deepEqual(entryImages({ id: "a", imageIds: ["img-1", "img-2"] }), ["img-1", "img-2"]);
  assert.deepEqual(entryImages({ id: "b", imageId: "img-old" }), ["img-old"]);
  assert.deepEqual(entryImages({ id: "c" }), []);
  // 新字段存在时不再回落到旧字段，避免同一张图进两次。
  assert.deepEqual(entryImages({ id: "d", imageIds: ["img-1"], imageId: "img-old" }), ["img-1"]);
});

test("组件生命周期不是任务的事实来源：controller 挂载时按服务端恢复，卸载时 abort 并停表", async () => {
  const controller = await read("../src/wrongBook/usePracticeController.ts");

  // 恢复来自 list，而不是组件里残留的 state。
  assert.match(controller, /featureRequest\(\s*"practice-generation",\s*\{ action: "list" \}/s);
  // 卸载时中止在途请求并清掉定时器，回到页面再重新起一份，不会有两份轮询。
  assert.match(controller, /return \(\) => \{\s*alive\.current = false;\s*c\.abort\(\);\s*clearInterval\(timer\);\s*\};/s);
  // 轮询是单飞的：上一轮没回来不会再发一轮。
  assert.match(controller, /if \(fetching \|\| c\.signal\.aborted\) return;/);
  // 提交去重 id 只在这一批选择内复用，成功后清掉，换数量/难度也清掉。
  assert.match(controller, /pendingId\.current \|\|= crypto\.randomUUID\(\);/);
  assert.match(controller, /function resetPendingSubmitId\(\) \{\s*pendingId\.current = null;\s*\}/s);
  // 重复点击被 lock 挡住，正在跑的任务也不允许再提交。
  assert.match(controller, /if \(lock\.current \|\| !canSubmit\) return;/);
  assert.match(controller, /selectedEntries\.length > 0 && !tooManyImages && !busy && !active/);

  // Practice 没有自己的 route，仍然属于错题本领域。
  const appRouter = await read("../src/app/AppRouter.tsx");
  assert.doesNotMatch(code(appRouter), /practice/i);
});
