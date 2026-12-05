import { readAppFile, readAppHostSources, readSource } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  clearActiveBatchCheckJob,
  readActiveBatchCheckJob,
  writeActiveBatchCheckJob,
} from "../src/solve/activeBatchCheckJob.ts";

const read = (relative: string) => readFile(new URL(relative, import.meta.url), "utf8");

/** 结构断言只看代码，注释里出现的写法不算数。 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function memoryLocalStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, String(value)),
    removeItem: (key: string) => values.delete(key),
  };
}

function withLocalStorage<T>(storage: unknown, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: storage },
  });
  try {
    return run();
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete (globalThis as any).window;
  }
}

test("durable 指针按账号分区：B 读不到 A 提交的任务", () => {
  const storage = memoryLocalStorage();
  withLocalStorage(storage, () => {
    writeActiveBatchCheckJob("user-a", { jobId: "job-a", subject: "math", createdAt: Date.now() });
    assert.equal(readActiveBatchCheckJob("user-a")?.jobId, "job-a");
    assert.equal(readActiveBatchCheckJob("user-b"), null);
    // 没有账号就没有指针，不会落到一个共享的 key 上。
    assert.equal(readActiveBatchCheckJob(""), null);
    assert.equal(readActiveBatchCheckJob(undefined), null);
  });
});

test("离开再回到做题页，指针还在，恢复的是同一个 jobId，而不是重新提交", () => {
  const storage = memoryLocalStorage();
  withLocalStorage(storage, () => {
    writeActiveBatchCheckJob("user-a", { jobId: "job-1", subject: "math", createdAt: Date.now() });
    // 第一次进入做题页。
    assert.equal(readActiveBatchCheckJob("user-a")?.jobId, "job-1");
    // 去别的页面再回来：指针没有被任何一方清掉。
    assert.equal(readActiveBatchCheckJob("user-a")?.jobId, "job-1");
    assert.equal(storage.values.size, 1, "同一个任务不该写出第二个指针");
  });
});

test("过期太久的指针自己作废，避免刷新后认领一个早就结束的任务", () => {
  const storage = memoryLocalStorage();
  withLocalStorage(storage, () => {
    writeActiveBatchCheckJob("user-a", {
      jobId: "job-old",
      subject: "math",
      createdAt: Date.now() - 31 * 60 * 1000,
    });
    assert.equal(readActiveBatchCheckJob("user-a"), null);
    assert.equal(storage.values.size, 0, "过期的指针要顺手清掉");
  });
});

test("清理指针带 jobId 时只清自己那一个，不会误删后来提交的新任务", () => {
  const storage = memoryLocalStorage();
  withLocalStorage(storage, () => {
    writeActiveBatchCheckJob("user-a", { jobId: "job-2", subject: "math", createdAt: Date.now() });
    // 一个迟到的旧任务收尾时想清掉指针，但当前指针已经指向新任务。
    clearActiveBatchCheckJob("user-a", "job-1");
    assert.equal(readActiveBatchCheckJob("user-a")?.jobId, "job-2");
    // 自己那一个可以清。
    clearActiveBatchCheckJob("user-a", "job-2");
    assert.equal(readActiveBatchCheckJob("user-a"), null);
  });
});

test("坏数据不会让做题页崩掉，只是当作没有任务", () => {
  const storage = memoryLocalStorage();
  withLocalStorage(storage, () => {
    storage.values.set("studywam-active-batch-check:user-a", "{ not json");
    assert.equal(readActiveBatchCheckJob("user-a"), null);
    storage.values.set("studywam-active-batch-check:user-a", JSON.stringify({ jobId: 42 }));
    assert.equal(readActiveBatchCheckJob("user-a"), null);
  });
});

test("老师查错的等待任务（F20 H5b，取代批量检查 controller）：只认对话里挂着的 pending、离开时安全停下、不重复提交", async () => {
  const jobs = await read("../src/solve/useHomeworkCheckJobs.ts");
  const session = await read("../src/solve/useSolveSession.ts");

  // 事实来源是对话里 pending 的 jobId：刷新、恢复历史会话后按它接着查，不扫描服务端最近任务，也从不提交新任务。
  assert.match(jobs, /pendingHomeworkJobs\(latest\.current\.conversation\)/);
  assert.doesNotMatch(code(jobs), /submitBatchCheck|getLatestBatchCheckStatus|writeActiveBatchCheckJob/);
  // 只在做题页、已登录时轮询；离开（换页、换会话、换账号、退出登录）时 abort，不留第二份轮询。
  assert.match(jobs, /if \(!pendingKey \|\| !enabled \|\| !accessToken\) return undefined;/);
  assert.match(jobs, /disposed = true;\s*controller\.abort\(\);/);
  // 审查修复：老师窗格被队友盖住时（路由仍是 solve）也不轮询。
  assert.match(session, /enabled: deps\.tab === "solve" && deps\.teacherVisible !== false && Boolean\(deps\.accessToken\) && Boolean\(deps\.historyOwnerId\)/);
  // 迟到的结果按 disposed 丢弃，不会写进别的会话。
  assert.ok((jobs.match(/if \(disposed/g) || []).length >= 2, "每一处写回都要先确认没有被作废");
  // 没成整份清单一律 failed：结果交给纯逻辑判定；服务端不认识的任务也只落成 failed。
  assert.match(jobs, /homeworkOutcomeFromJob\(status, job\.jobId, imageCount\)/);
  assert.match(jobs, /batch_check_not_found/);
  // 任务 API 契约没有被改写。
  assert.doesNotMatch(code(jobs), /wrangler|cloudflare|\bQueues\b/i);
});

test("做题会话：迟到的响应不会写进新一轮，中断保留本轮正文", async () => {
  const session = await read("../src/solve/useSolveSession.ts");

  /*
   * 收尾必须"只清理自己那一轮"。
   * 回复到达后会先 setAiBusy(false) 让用户能接着发下一轮，而历史落盘还在跑；
   * 如果 finally 无条件清状态，旧请求的收尾会把**新请求**的 busy 清掉。
   * 所以这里要求 controller 比对与状态清理在同一个守卫块里。
   */
  assert.match(
    session,
    /if \(solveRequestControllerRef\.current === controller\) \{\s*solveRequestControllerRef\.current = null;\s*setAiBusy\(false\);\s*\}/s,
    "收尾必须只在仍是当前请求时清理，且不能漏掉 controller 比对",
  );
  // 反向：不得存在"无条件清 busy"的收尾
  assert.doesNotMatch(
    session,
    /\}\s*finally\s*\{\s*setAiBusy\(false\);/,
    "finally 里不得无条件清 busy",
  );
  // P5: 停止保留用户输入与真实 partial，不撤销 conversation。
  // Real stopped-body and sanitized diagram persistence are exercised by the
  // mounted hook in solve-practice-forbid.test.ts; avoid matching helper syntax.
  assert.doesNotMatch(session, /setConversation\(base\.slice\(0, -1\)\)/);
  // 只有可重试的错误才留重试上下文。
  assert.match(session, /setRetryContext\(isRetryableAiError\(e\) \? \{ base, turnSubject, turnModel, requestOptions \} : null\);/);
  // 模型与 provider 语义不在这里改。
  assert.match(session, /const turnModel = "default";/);
  assert.match(session, /deps\.allFreeMode \? "default" : turnModel/);
  assert.doesNotMatch(code(session), /reasoning_effort|deepseek|qwen/i);
});

test("subject 与 activeSubject 是两件事，不能合并", async () => {
  const [session, app] = await Promise.all([
    read("../src/solve/useSolveSession.ts"),
    readAppFile(),
  ]);

  // 对话开始那一刻锁定学科，之后每一轮都用它。
  assert.match(session, /const turnSubject = isFirst \? deps\.subject : activeSubject;/);
  assert.match(session, /setActiveSubject\(turnSubject\);/);
  // 两个默认值也是分开的。
  assert.match(session, /useState\(deps\.defaultSolveSubject\)/);
  assert.match(app, /defaultSolveSubject: DEFAULT_SOLVE_SUBJECT,/);
  assert.match(app, /defaultSubject: DEFAULT_SUBJECT,/);
  assert.match(app, /useStudyViewModel\(/);
  // 顶部显示用哪个学科：对话进行中用锁定的，否则用新对话的起始学科（F21 K3a：主页没有科目行，不再跟着筛选走）。
  assert.match(await readSource("src/app/runtime/useStudyViewModel.ts"), /const solveSubject = solve\.conversation\.length > 0 \? solve\.activeSubject : solveStartSubject;/);
  // 换科目会重置拆题队列（以前由批量检查 controller 的 effect 顺手做，F20 H5b 起归会话自己）。
  assert.match(
    session,
    /useEffect\(\(\) => \{\s*if \(questionSubjectRef\.current === deps\.subject\) return;\s*questionSubjectRef\.current = deps\.subject;\s*deps\.questionQueue\.reset\(\);\s*\}, \[deps\.subject\]\);/s,
  );
});

test("拆题队列：勾过的题不重复记，换一批题整体清空", async () => {
  const source = await read("../src/solve/useQuestionQueue.ts");
  assert.match(source, /previous\.includes\(id\) \? previous : \[\.\.\.previous, id\]/);
  assert.match(
    source,
    /setPendingQuestions\(null\);\s*setDoneIds\(\[\]\);\s*setSelectedQuestionIdsState\(\[\]\);\s*setSource\(EMPTY_SOURCE\);/s,
  );
});
