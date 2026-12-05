import { readAppFile, readAppHostSources, readSource } from "./helpers/appSources.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (relative: string) => readFile(new URL(relative, import.meta.url), "utf8");

/** 结构断言只看代码，注释里出现的写法不算数。 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const [app, appRouter, routeContent] = await Promise.all([
  readAppFile(),
  read("../src/app/AppRouter.tsx"),
  read("../src/app/RouteContent.tsx"),
]);

const appCode = code(app);
const hostCode = code(await readAppHostSources());
const persistence = await readSource("src/history/useHistoryPersistence.ts");
const persistenceCode = code(persistence);
const wrongActions = await readSource("src/wrongBook/useWrongBookActions.ts");
const historyActions = await readSource("src/history/useHistoryActions.ts");

test("每个 feature 只有一个 runtime owner，App 不再自己声明它们的 state", () => {
  // 迁走的 state 不能在 App 里留下第二份声明。
  for (const declaration of [
    "const [conversation, setConversation]",
    "const [problemImages, setProblemImages]",
    "const [aiBusy, setAiBusy]",
    "const [batchCheck, setBatchCheck]",
    "const [batchCheckBusy, setBatchCheckBusy]",
    "const [pendingQuestions, setPendingQuestions]",
    "const [explainMessages, setExplainMessages]",
    "const [explainImages, setExplainImages]",
    "const [activeSubject, setActiveSubject]",
    "const [chatPageImageBusy, setChatPageImageBusy]",
  ]) {
    assert.doesNotMatch(hostCode, new RegExp(declaration.replace(/[[\]]/g, "\\$&")), `${declaration} 应该已经迁出 App`);
  }
  // 请求/任务的引用也不再由 App 持有。
  for (const ref of ["solveRequestControllerRef", "explainRequestControllerRef", "batchCheckRunRef", "batchCheckRequestRef", "activeSessionRef", "activeExplainSessionRef"]) {
    assert.doesNotMatch(hostCode, new RegExp(`\\b${ref}\\b`), `${ref} 应该已经迁出 App`);
  }
});

test("历史只有三个写入方，各自对应一种会话类型，没有重复保存", () => {
  assert.match(app, /useHistoryPersistence\(/);
  for (const writer of ["persistChatHistory", "persistExplainHistory", "persistHistorySnapshot"]) {
    assert.equal(
      // App 是 TSX：定义可能带类型注解（const x: Type = async …），仍然只能有一处。
      (persistenceCode.match(new RegExp(`const ${writer}(?::[^\\n]*?)? = async`, "g")) || []).length,
      1,
      `${writer} 只能有一个定义`,
    );
  }
  // 三种类型各自只写一次。
  assert.equal((persistenceCode.match(/historyType: HISTORY_TYPES\.chat/g) || []).length, 1);
  assert.equal((persistenceCode.match(/historyType: HISTORY_TYPES\.solve/g) || []).length, 1);
  // explain 的记录形状已经搬进 feature，App 这边不再自己拼一份。
  assert.doesNotMatch(persistenceCode, /historyType: HISTORY_TYPES\.explain/);
  assert.match(persistence, /buildExplainHistorySession\(\{/);
});

test("会话身份归各自 feature，App 只通过窄桥读写", () => {
  assert.match(app, /useWrongBookActions\(/);
  assert.match(app, /useHistoryActions\(/);
  // 做题会话
  assert.match(app, /solve\.getActiveSessionId\(\)/);
  assert.match(wrongActions, /solve\.linkActiveSessionToEntry\(entryId, imageIds, subjectKey\)/);
  assert.match(app, /solve\.completeActiveSession\(\);/);
  assert.match(historyActions, /solve\.renameActiveSession\(id, nextTitle\);/);
  // 讲题会话
  assert.match(historyActions, /explain\.renameActiveSession\(id, nextTitle\);/);
  assert.match(historyActions, /explain\.resume\(\{ \.\.\.session, persistedMessageImageIds \}, restoredMessages\)/);
  // 聊天会话
  // 允许对恢复出的消息做类型断言，调用本身不变。
  assert.match(historyActions, /chatThread\.resume\(\{ \.\.\.session, persistedMessageImageIds \}, restoredMessages(?: as [\w[\]]+)?\)/);
});

test("跨 feature 只走窄 actions，没有把整个 App runtime 交出去", async () => {
  for (const route of ["solve", "chat", "explain", "wrongBook", "cards"]) {
    const builder = `build${route[0].toUpperCase()}${route.slice(1)}RouteProps`;
    assert.match(app, new RegExp(`const ${route}RouteProps = ${builder}\\(`));
    const implementation = await readSource(`src/app/runtime/routes/${route}.ts`);
    assert.match(implementation, new RegExp(`export function ${builder}\\(`));
    assert.match(implementation, /^\s{4}actions: \{$/m);
  }
  // 没有出现万能的 appActions / AppContext。
  assert.doesNotMatch(hostCode, /createContext|appActions|AppContext/);
});

test("Phase 8 之后 App 仍然是 runtime host：route 只拿到视图数据", () => {
  // 页面归 route，runtime 归 App：两边都只有一个 owner。
  assert.match(app, /const tab = useRouteTab\(\);/);
  assert.match(app, /<RouteContent/);
  assert.doesNotMatch(hostCode, /AppLegacyWorkspace|tabRef|renderRouteContent/);
  // route 表本身不碰 runtime，它只把 App 交下来的 props 分发给各自的页面。
  assert.doesNotMatch(
    code(routeContent),
    /useState|useEffect|useRef|useSolveSession|useChatThread|useExplainSession|useBatchCheckController|useQuestionQueue/,
  );
});

test("基础设施没有被本阶段改动：仍然是 Netlify 后端契约", () => {
  for (const source of [hostCode, code(appRouter)]) {
    assert.doesNotMatch(source, /wrangler|cloudflare|\bQueues\b/i);
  }
});
