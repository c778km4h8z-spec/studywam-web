/**
 * W01 反向验证驱动（mutation check）
 *
 * 用途：证明「停在最底 → 追加 → 跟随」这条行为**来自应用代码**，
 * 而不是浏览器原生 scroll anchoring 顺手修的。
 *
 * 做法：加载 mutation-nofollow.html —— 那一页把 ConversationScroll 源码
 * 当文本取回、在内存里注掉"观测内容高度"那一行再执行。产品文件不动。
 *
 * 判定：
 *   · 变异已生效（页面自己报 applied）
 *   · 同一个动作**不再跟随**（bottomDistance 明显 > 0）
 * 两条都成立才算反向验证通过；如果变异后照样跟随，说明跟随另有来源，
 * 正常那份数据就不能算应用代码的功劳 —— 这个脚本会如实报失败。
 *
 * 用法：
 *   CDP_PORT=9333 W01_MUTATION_URL=http://127.0.0.1:5199/test/browser/mutation-nofollow.html \
 *     node test/browser/mutation-driver.mjs
 */
import { WebSocket } from "ws";

const PORT = Number(process.env.CDP_PORT || 9333);
const URL = process.env.W01_MUTATION_URL
  || "http://127.0.0.1:5199/test/browser/mutation-nofollow.html";
const MIN_REGRESSION = 24;

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
if (!page) throw new Error("找不到调试目标");

const ws = new WebSocket(page.webSocketDebuggerUrl, { maxPayload: 64 * 1024 * 1024 });
await new Promise((res, rej) => { ws.once("open", res); ws.once("error", rej); });

let nextId = 1;
const pending = new Map();
const pageErrors = [];
ws.on("message", (raw) => {
  const msg = JSON.parse(raw.toString());
  if (msg.method === "Runtime.exceptionThrown") {
    pageErrors.push(msg.params.exceptionDetails.exception?.description || "unknown");
  }
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
});
function send(method, params = {}) {
  const id = nextId++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
async function ev(expression) {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || "页面内异常");
  return r.result.value;
}
const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

await send("Page.enable");
await send("Runtime.enable");
await send("Page.navigate", { url: URL });
await settle(4000);

const results = [];
let failedCount = 0;
const check = (name, ok, detail) => {
  results.push({ name, pass: !!ok, ...detail });
  if (!ok) failedCount += 1;
};

const mutationState = await ev(`document.body.dataset.mutation || "missing"`);
check("变异已生效（源码被改写并执行）", mutationState === "applied", { mutationState });

const PROBE = `(() => {
  const s = document.querySelector('.msc-conversation-scroll');
  if (!s) return null;
  return {
    scrollTop: s.scrollTop,
    scrollHeight: s.scrollHeight,
    clientHeight: s.clientHeight,
    bottomDistance: s.scrollHeight - s.clientHeight - s.scrollTop,
    blocks: s.querySelectorAll('p').length,
    overflowY: getComputedStyle(s).overflowY,
  };
})()`;

check("滚动容器已挂载", (await ev(PROBE)) !== null, {});

/** 滚到最底：赋值后按实测继续合拢，并等一拍让 scroll 事件落地。 */
async function scrollToBottom() {
  await ev(`(() => {
    const s = document.querySelector('.msc-conversation-scroll');
    s.style.scrollBehavior = 'auto';
    s.scrollTop = 1e7;
  })()`);
  await settle(300);
  const state = await ev(PROBE);
  return {
    scrollTop: state.scrollTop,
    scrollHeight: state.scrollHeight,
    clientHeight: state.clientHeight,
    bottomDistance: state.bottomDistance,
    overflowY: state.overflowY,
  };
}

// 停在最底
const bottom = await scrollToBottom();
const before = await ev(PROBE);
check("变异版：追加前确实停在最底（动作前提）", before && before.bottomDistance <= 24, {
  ...bottom,
  blocks: before?.blocks,
});

// 同样的动作：追加一段内容
await ev(`document.getElementById('append').click()`);
await settle();
const after = await ev(PROBE);

check("变异版：内容确实变多了（动作真的发生）", after && before && after.blocks > before.blocks, {
  blocksBefore: before?.blocks,
  blocksAfter: after?.blocks,
});
check("变异版：停掉了内容观测后**不再跟随**（证明跟随来自应用代码）",
  after && after.bottomDistance > MIN_REGRESSION, {
    bottomDistanceAfter: after?.bottomDistance,
    threshold: MIN_REGRESSION,
    scrollTopBefore: before?.scrollTop,
    scrollTopAfter: after?.scrollTop,
  });
check("页面内无未捕获异常", pageErrors.length === 0, { pageErrors });

console.log(JSON.stringify({ pass: failedCount === 0, failed: failedCount, results }, null, 2));
ws.close();
process.exit(failedCount === 0 ? 0 : 1);
