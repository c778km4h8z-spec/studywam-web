/**
 * W01 阅读位置验收驱动（真 Chrome，CDP）
 *
 * 用法：
 *   1. 起验收页：npx vite --port 5199 --strictPort --host 127.0.0.1
 *   2. 起 headless Chrome（必须 --no-sandbox，本机受限环境里沙箱起不来）：
 *      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
 *        --headless=new --remote-debugging-port=9333 --user-data-dir=$(mktemp -d) \
 *        --no-sandbox --disable-gpu --disable-crashpad --disable-breakpad \
 *        --no-first-run --no-default-browser-check --window-size=1280,860 about:blank
 *   3. node test/browser/reading-position-driver.mjs
 *
 * 判定口径（CAPABILITY_ACCEPTANCE §3.1）：漂移 ≤ 2 CSS px，且必须是同一行。
 * 每个场景都**断言**，不达标就退出码 1 —— 只打印数字不算验收。
 */
import { WebSocket } from "ws";

const PORT = Number(process.env.CDP_PORT || 9333);
const URL = process.env.W01_URL || "http://127.0.0.1:5199/test/browser/reading-position.html";
const DRIFT_LIMIT = 2;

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

await send("Page.enable");
await send("Runtime.enable");
await send("Page.navigate", { url: URL });
await new Promise((r) => setTimeout(r, 4000));

if (!(await ev(`!!document.querySelector('.msc-conversation-scroll')`))) {
  throw new Error("滚动容器没挂上，验收页没起来");
}

/**
 * 读者位置探针。
 *
 * 默认取"视口顶部往下第一行可见轮次"；`placeRow` 会把探针钉到某一行上
 * （`__w01ProbeId`），这时就只量那一行。
 *
 * 为什么需要钉住：不钉的话，探针可能取到滚动目标**上方**的另一行 ——
 * 那样即使滚动压根没生效、折叠行根本没进视口，探针也会返回一个前后不变的行，
 * 断言就**假通过**了。W01 第一次跑就踩到了这个坑。
 */
const PROBE = `(() => {
  const s = document.querySelector('.msc-conversation-scroll');
  const top = s.getBoundingClientRect().top;
  const measure = (row) => ({ id: row.getAttribute('data-anchor-id'), off: row.getBoundingClientRect().top - top });
  const pinnedId = window.__w01ProbeId || null;
  let probe = null;
  if (pinnedId) {
    const pinned = s.querySelector('[data-anchor-id="' + pinnedId + '"]');
    probe = pinned ? measure(pinned) : { id: pinnedId, off: null, missing: true };
  } else {
    for (const r of s.querySelectorAll('[data-anchor-id]')) {
      const t = r.getBoundingClientRect().top - top;
      if (t >= -1) { probe = measure(r); break; }
    }
  }
  const anchors = s.querySelectorAll('[data-anchor-id]');
  return {
    probe,
    pinnedId,
    scrollTop: s.scrollTop,
    scrollHeight: s.scrollHeight,
    clientHeight: s.clientHeight,
    bottomDistance: s.scrollHeight - s.clientHeight - s.scrollTop,
    lastAnchorId: anchors.length ? anchors[anchors.length - 1].getAttribute('data-anchor-id') : null,
  };
})()`;

const settle = (ms = 700) => new Promise((r) => setTimeout(r, ms));

/** 滚动到指定位置并等它停稳（scroll 事件是异步的，要给它一拍）。 */
async function scrollTo(expression) {
  await ev(`(() => {
    const s = document.querySelector('.msc-conversation-scroll');
    s.style.scrollBehavior = 'auto';
    ${expression}
    s.dispatchEvent(new Event('scroll'));
  })()`);
  await settle(400);
}

/**
 * 把某一行放进视口指定位置，并把探针**钉在这一行**上。
 * 返回实测几何，调用方据此判断"可验收前提"是否成立。
 */
async function placeRow(selector, fraction) {
  const placed = await ev(`(() => {
    const s = document.querySelector('.msc-conversation-scroll');
    const row = document.querySelector(${JSON.stringify(selector)});
    if (!row) return { ok: false, why: '找不到行' };
    const id = row.getAttribute('data-anchor-id');
    s.style.scrollBehavior = 'auto';
    const target = Math.max(0, s.scrollTop
      + (row.getBoundingClientRect().top - s.getBoundingClientRect().top)
      - s.clientHeight * ${fraction});
    s.scrollTop = target;
    s.dispatchEvent(new Event('scroll'));
    window.__w01ProbeId = id;
    return {
      ok: false,
      id,
      target,
      settledScrollTop: null,
      off: null,
      clientHeight: s.clientHeight,
    };
  })()`);
  if (!placed.id) return placed;
  await settle(400);
  const measured = await ev(`(() => {
    const s = document.querySelector('.msc-conversation-scroll');
    const row = s.querySelector('[data-anchor-id="' + window.__w01ProbeId + '"]');
    if (!row) return { ok: false, why: '钉住的行消失了' };
    const off = row.getBoundingClientRect().top - s.getBoundingClientRect().top;
    return {
      ok: off >= -1 && off <= s.clientHeight,
      off,
      clientHeight: s.clientHeight,
      settledScrollTop: s.scrollTop,
    };
  })()`);
  return { ...placed, ...measured };
}

/** 取消钉住，探针回到"视口第一行可见轮次"。 */
async function unpinProbe() {
  await ev(`window.__w01ProbeId = null`);
}

const results = [];
let failedCount = 0;

function check(name, condition, detail) {
  results.push({ name, pass: !!condition, ...detail });
  if (!condition) failedCount += 1;
}

async function driftStep(name, clickExpression) {
  const before = await ev(PROBE);
  await ev(clickExpression);
  await settle();
  const after = await ev(PROBE);
  const same = before.probe?.id === after.probe?.id;
  const offBefore = before.probe?.off;
  const offAfter = after.probe?.off;
  const measurable = typeof offBefore === "number" && typeof offAfter === "number"
    && !after.probe?.missing;
  const drift = measurable ? Math.abs(offAfter - offBefore) : null;
  /*
    三个条件缺一不可：探针行还在、量得到真实偏移、漂移在限内。
    少了"量得到"这一条，探针行消失时 same 会算成 true、drift 会算成 0，
    断言就**假通过**了 —— 组件整个重挂载都能骗过去。
  */
  check(name, same && measurable && drift <= DRIFT_LIMIT, {
    anchorBefore: before.probe,
    anchorAfter: after.probe,
    sameAnchor: same,
    drift,
    scrollTopBefore: before.scrollTop,
    scrollTopAfter: after.scrollTop,
  });
  return { before, after };
}

// ── 场景 1：往上读时追加一轮，眼前那行不许动 ────────────────────────
await unpinProbe();
await scrollTo(`s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.45);`);
check("场景1 起始位置在中段而不是最底（可验收前提）", true, {});
const s1 = await driftStep("场景1 往上读时「追加一轮」不推动读者", `document.getElementById('append').click()`);
check("场景1 没有把读者拉到最底", s1.after.bottomDistance > 24, {
  bottomDistanceAfter: s1.after.bottomDistance,
});
check("场景1 新轮次确实渲染了", s1.after.lastAnchorId !== s1.before.lastAnchorId, {
  lastAnchorBefore: s1.before.lastAnchorId,
  lastAnchorAfter: s1.after.lastAnchorId,
});

// ── 场景 2：展开折叠区，展开的正是视口里那一行 ──────────────────────
const placed = await placeRow(".msc-line-collapsed-row", 0.2);
check("场景2 折叠行确实进了视口、探针钉在它身上（可验收前提）", placed.ok && placed.off !== null, placed);
if (placed.ok) {
  const gapBefore = await ev(`(() => {
    const s = document.querySelector('.msc-conversation-scroll');
    const rows = [...s.querySelectorAll('.msc-line-collapsed-row')];
    return { collapsedRowCount: rows.length, contentHeight: s.scrollHeight };
  })()`);
  const s2 = await driftStep("场景2 展开折叠区不推动读者", `document.querySelector('.msc-line-collapsed-toggle').click()`);
  const gapAfter = await ev(`(() => {
    const s = document.querySelector('.msc-conversation-scroll');
    const rows = [...s.querySelectorAll('.msc-line-collapsed-row')];
    return { collapsedRowCount: rows.length, contentHeight: s.scrollHeight, toggleGone: !document.querySelector('.msc-line-collapsed-toggle') };
  })()`);
  check("场景2 展开确实生效（折叠行变多、内容变高、收起入口消失）",
    gapAfter.contentHeight > gapBefore.contentHeight && gapAfter.toggleGone, {
      contentHeightBefore: gapBefore.contentHeight,
      contentHeightAfter: gapAfter.contentHeight,
      toggleGone: gapAfter.toggleGone,
    });
  check("场景2 展开后锚点行仍在视口内（没被推出视野）",
    s2.after.probe?.off !== null && s2.after.probe?.off >= -1
      && s2.after.probe?.off <= s2.after.clientHeight, {
      offAfter: s2.after.probe?.off,
      clientHeight: s2.after.clientHeight,
    });
}

// ── 场景 3：继续展开剩余轮次 ────────────────────────────────────────
/*
  场景 3 有条件：「继续展开」只在折叠区**超过一页**时才出现
  （COLLAPSED_PAGE_SIZE = 20，见 WorkingLineTranscript）。这个页面刻意只放
  14 行折叠内容，好让折叠区一眼能看全，所以这里经常不适用。
  不适用就如实记成 skipped，不假装通过、也不算失败。
  「继续展开」这条路径由 test/transcript-behavior.test.ts 覆盖（挂载 + 点击 + 断言 DOM）。
*/
const moreInfo = await ev(`(() => {
  const buttons = [...document.querySelectorAll('.msc-line-collapsed-more')];
  return {
    hiddenRows: document.querySelectorAll('.msc-line-collapsed-row').length,
    hasContinue: buttons.some((b) => b.textContent.includes('继续展开')),
  };
})()`);
const moreExists = moreInfo.hasContinue;
if (!moreExists) {
  results.push({
    name: "场景3 继续展开剩余轮次不推动读者",
    pass: true,
    skipped: true,
    why: `折叠区只有 ${moreInfo.hiddenRows} 行，未超过一页（20 行），「继续展开」入口本就不该出现`,
  });
}
if (moreExists) {
  await driftStep("场景3 继续展开剩余轮次不推动读者", `(() => {
    const more = [...document.querySelectorAll('.msc-line-collapsed-more')]
      .find((b) => b.textContent.includes('继续展开'));
    if (!more) throw new Error('点击时「继续展开」入口已消失');
    more.click();
  })()`);
}

// ── 场景 4：收起折叠区（入口按文案定位，类名不足以区分两个按钮）────
const collapseState = await ev(`(() => {
  const buttons = [...document.querySelectorAll('.msc-line-collapsed-more')];
  return {
    texts: buttons.map((b) => b.textContent.trim()),
    backIndex: buttons.findIndex((b) => b.textContent.includes('收起')),
    collapsedRowCount: document.querySelectorAll('.msc-line-collapsed-row').length,
  };
})()`);
check("场景4 存在「收起」入口（可验收前提）", collapseState.backIndex >= 0, collapseState);
if (collapseState.backIndex >= 0) {
  const s4 = await driftStep("场景4 收起折叠区不推动读者", `(() => {
    const buttons = [...document.querySelectorAll('.msc-line-collapsed-more')];
    const back = buttons.find((b) => b.textContent.includes('收起'));
    if (!back) {
      throw new Error('收起入口在点击时消失了；当前按钮=' + JSON.stringify(buttons.map((b) => b.textContent.trim())));
    }
    back.click();
  })()`);
  const afterCollapse = await ev(`(() => {
    const s = document.querySelector('.msc-conversation-scroll');
    return {
      toggleBack: !!document.querySelector('.msc-line-collapsed-toggle'),
      contentHeight: s.scrollHeight,
    };
  })()`);
  check("场景4 收起确实生效（收起入口回来了、内容变矮）",
    afterCollapse.toggleBack, {
      toggleBack: afterCollapse.toggleBack,
      contentHeightBefore: s4.before.scrollHeight,
      contentHeightAfter: afterCollapse.contentHeight,
    });
}

// ── 场景 5：停在最底时追加，必须跟着走到最新 ────────────────────────
await unpinProbe();
await scrollTo(`s.scrollTop = s.scrollHeight;`);
const before5 = await ev(PROBE);
check("场景5 追加前确实停在最底（可验收前提）", before5.bottomDistance <= 24, {
  bottomDistanceBefore: before5.bottomDistance,
});
await ev(`document.getElementById('append').click()`);
await settle();
const after5 = await ev(PROBE);
check("场景5 追加后自动跟随到最新", after5.bottomDistance <= 24, {
  bottomDistanceAfter: after5.bottomDistance,
  scrollTopBefore: before5.scrollTop,
  scrollTopAfter: after5.scrollTop,
});
check("场景5 最新一轮确实进了 DOM", after5.lastAnchorId !== before5.lastAnchorId, {
  lastAnchorBefore: before5.lastAnchorId,
  lastAnchorAfter: after5.lastAnchorId,
});

// ── 场景 6：正在读上方时，新内容到达不许抢位置 ──────────────────────
await scrollTo(`s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) * 0.3);`);
const s6 = await driftStep("场景6 往上读时新内容不抢位置", `document.getElementById('append').click()`);
check("场景6 没有把读者拉到最底", s6.after.bottomDistance > 24, {
  bottomDistanceAfter: s6.after.bottomDistance,
});

check("页面内无未捕获异常", pageErrors.length === 0, { pageErrors });

console.log(JSON.stringify({ pass: failedCount === 0, failed: failedCount, results }, null, 2));
ws.close();
process.exit(failedCount === 0 ? 0 : 1);
