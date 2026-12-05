# R1-03 · 三颗球七种动作 执行细则

> 设计稿：`design/StudyWAM 专项书本.dc.html` → `2c`（七种动作的大样 + 实际尺寸 + 串起来播放）。`2b` 的「对一对你写的…」是实际尺寸在对话里的样子。
> 现状：`src/ui/BounceDots.tsx` + `src/msc-theme.css` 第 4351 行起的 `.msc-bounce*`（碰撞动画）。使用处：`WorkingLineTranscript.tsx:611`、`ExplainPage.tsx:414`、`SolvePage.tsx:663`。
> 原则不变（`statusPhrases.ts` 注释）：**阶段由真实进度决定**，动画只是跟着阶段换，不按时钟假装推进。

---

## 1. 七种动作与触发

| motion | 名字 | 动作（大样见 2c） | 这一轮接的触发 | 以后接（F11 增补） |
|---|---|---|---|---|
| `read` | 读题 | 三颗球原地从左到右依次跳一下 | 现有阶段 `preparing`、`reading`、`discovering` | — |
| `orbit` | 翻找 | 三颗球绕成一圈，后面的变小变淡 | 现有 `boot.loading`、`batchCheck.queued` | `book_context`、`search_chats` 工具事件 |
| `open` | 打开卷子 | 叠着的球向两边摊开，中间那颗被抬起 | 现有 `boot.preparing` | `open_paper` 工具事件 |
| `think` | 想 | **现有碰撞动画，一帧都不改** | 现有 `reasoning`、`composing`、`finalizing` | — |
| `draw` | 画图 | 球沿抛物线一颗接一颗走过去，身后一道铅笔线 | 流里读到 `<diagram>` 未闭合（R1-01） | — |
| `swap` | 对一对 | 两边交换位置，中间那颗点头 | `explain.reasoning`、`batchCheck.checking`；做题里**上一条是学生的回答**时的 `reasoning` | — |
| `gather` | 写好了 | 聚到中间合成一颗后消失 | 第一个回答字（现有 `msc-dots-gather` 退场，改用这个） | — |

映射集中写在一个函数里（新文件 `src/ui/bounceMotion.ts`）：

```ts
export type BounceMotion = "read" | "orbit" | "open" | "think" | "draw" | "swap" | "gather";

export function motionForPhase(pool: StatusPool, phase: string, ctx: { afterStudentAnswer?: boolean; drawing?: boolean; answerStarted?: boolean }): BounceMotion {
  if (ctx.answerStarted) return "gather";
  if (ctx.drawing) return "draw";
  if (pool === "boot") return phase === "loading" ? "orbit" : "open";
  if (pool === "batchCheck") return phase === "queued" ? "orbit" : phase === "checking" ? "swap" : phase === "reading" || phase === "preparing" ? "read" : "think";
  if (phase === "preparing" || phase === "reading" || phase === "discovering") return "read";
  if (phase === "reasoning" && (pool === "explain" || ctx.afterStudentAnswer)) return "swap";
  return "think";
}
```

说法：现有说法池不动；新增两个阶段的说法（`src/copy/status.ts`，中英）：
- `drawing`: `["画图…"]` / `["Drawing…"]`
- `checkingStudent`: `["对一对你写的…", "把你写的和原题放在一起看…"]` / `["Checking what you wrote…", "Putting your step next to the question…"]`

`swap` 由「做题 + 上一条是学生回答 + reasoning」触发时，说法用 `checkingStudent`；其余情况沿用原阶段说法。

---

## 2. 切换规则

1. **最短停留 800ms**：新动作到达时，当前动作已经播了不到 800ms，就等到 800ms 再切。
2. **最多排队 1 个**：等待期间又来了新动作，只保留最新的那个。
3. **`gather` 例外**：一旦第一个回答字到达，跳过排队，直接播 `gather`（时长 600ms，只播一次），然后卸载。
4. 切换时不做交叉淡化：直接换关键帧（球的起点都是 x=0/10/20、y=0 的队形，所以切换不跳）。`open` 和 `gather` 的起点是三颗叠在中间，切入时先用 120ms 把两边的球收拢（`transition: transform var(--dur-fast)`）。
5. `prefers-reduced-motion: reduce`：所有动作停成三颗静止的点（同现有规则），只换文字。

实现放 `src/ui/useBounceMotion.ts`（`useState` + `setTimeout`，组件卸载时清理）。

---

## 3. 组件

```tsx
// src/ui/BounceDots.tsx
import type { BounceMotion } from "./bounceMotion.ts";

export default function BounceDots({ size = "sm", motion = "think" }: { size?: "sm" | "md"; motion?: BounceMotion }) {
  return (
    <span className={`msc-bounce msc-bounce-${size}`} data-motion={motion} aria-hidden="true">
      <span className="msc-bounce-ball"><i /></span>
      <span className="msc-bounce-ball"><i /></span>
      <span className="msc-bounce-ball"><i /></span>
      {/* 轨迹放在三颗球后面，现有 :nth-child(1..3) 的颜色规则不受影响 */}
      {motion === "draw" && (
        <svg className="msc-bounce-trace" viewBox="0 0 27 20" aria-hidden="true">
          <path d="M3.5 16.5 Q13.5 -7.5 23.5 16.5" />
        </svg>
      )}
    </span>
  );
}
```

三颗球顺序和颜色**不变**：第 1 颗 `--zhu`、第 2 颗 `--pen`、第 3 颗 `--qing`（现有规则）。

---

## 4. CSS（追加在 `msc-theme.css` 现有 `@keyframes msc-bounce-y` 之后）

现有 `.msc-bounce`、`.msc-bounce-ball`、`msc-bounce-x`、`msc-bounce-y` **全部保留**，它们就是 `think`。下面的规则只在 `data-motion` 不是 `think` 时覆盖。数值与设计稿 2c 完全一致（设计稿里叫 `sw-*`，这里改名 `msc-bounce-*`）。

```css
/* 非 think：外层不再横移，动画放在外层 span 上，内层 i 静止 */
.msc-bounce:not([data-motion="think"]) .msc-bounce-ball { animation: none; transform-origin: 50% 100%; }
.msc-bounce:not([data-motion="think"]) .msc-bounce-ball > i { animation: none; }

/* read：原地依次跳 */
.msc-bounce[data-motion="read"] .msc-bounce-ball { animation: msc-bounce-read 1.5s ease-in-out infinite; }
.msc-bounce[data-motion="read"] .msc-bounce-ball:nth-child(1) { left: 0; }
.msc-bounce[data-motion="read"] .msc-bounce-ball:nth-child(2) { left: 10px; animation-delay: .2s; }
.msc-bounce[data-motion="read"] .msc-bounce-ball:nth-child(3) { left: 20px; animation-delay: .4s; }

/* orbit：绕圈 */
.msc-bounce[data-motion="orbit"] .msc-bounce-ball { animation: msc-bounce-orbit 1.8s linear infinite; }
.msc-bounce[data-motion="orbit"] .msc-bounce-ball:nth-child(2) { animation-delay: -.6s; }
.msc-bounce[data-motion="orbit"] .msc-bounce-ball:nth-child(3) { animation-delay: -1.2s; }

/* open：两边摊开、中间抬起 */
.msc-bounce[data-motion="open"] .msc-bounce-ball:nth-child(1) { animation: msc-bounce-open-l 1.6s ease-in-out infinite; }
.msc-bounce[data-motion="open"] .msc-bounce-ball:nth-child(2) { animation: msc-bounce-open-m 1.6s ease-in-out infinite; z-index: 1; }
.msc-bounce[data-motion="open"] .msc-bounce-ball:nth-child(3) { animation: msc-bounce-open-r 1.6s ease-in-out infinite; }

/* draw：沿抛物线 + 铅笔线 */
.msc-bounce[data-motion="draw"] .msc-bounce-ball { animation: msc-bounce-draw 1.5s linear infinite; }
.msc-bounce[data-motion="draw"] .msc-bounce-ball:nth-child(2) { animation-delay: -.5s; }
.msc-bounce[data-motion="draw"] .msc-bounce-ball:nth-child(3) { animation-delay: -1s; }
.msc-bounce-trace { position: absolute; z-index: -1; left: 0; top: 0; width: 27px; height: 20px; overflow: visible; }
.msc-bounce-trace path { fill: none; stroke: var(--pencil); stroke-width: .9; stroke-linecap: round; stroke-dasharray: 40; animation: msc-bounce-trace 1.5s linear infinite; }

/* swap：1 号从上方、3 号从下方交换，2 号点头 */
.msc-bounce[data-motion="swap"] .msc-bounce-ball:nth-child(1) { animation: msc-bounce-swap-a 2s ease-in-out infinite; z-index: 1; }
.msc-bounce[data-motion="swap"] .msc-bounce-ball:nth-child(2) { animation: msc-bounce-nod 2s ease-in-out infinite; }
.msc-bounce[data-motion="swap"] .msc-bounce-ball:nth-child(3) { animation: msc-bounce-swap-b 2s ease-in-out infinite; }

/* gather：只播一次 */
.msc-bounce[data-motion="gather"] .msc-bounce-ball:nth-child(1) { animation: msc-bounce-gather-l .6s cubic-bezier(.4,0,.2,1) both; }
.msc-bounce[data-motion="gather"] .msc-bounce-ball:nth-child(2) { animation: msc-bounce-gather-m .6s cubic-bezier(.4,0,.2,1) both; }
.msc-bounce[data-motion="gather"] .msc-bounce-ball:nth-child(3) { animation: msc-bounce-gather-r .6s cubic-bezier(.4,0,.2,1) both; }

@keyframes msc-bounce-read { 0%, 46%, 100% { transform: translateY(0) scale(1, 1); } 6% { transform: translateY(0) scale(1.16, .84); } 18% { transform: translateY(-8px) scale(.88, 1.12); } 30% { transform: translateY(0) scale(1.14, .86); } 38% { transform: translateY(0) scale(1, 1); } }
@keyframes msc-bounce-orbit { 0% { transform: translate(0, 0) scale(1); opacity: 1; } 25% { transform: translate(10px, -7px) scale(.72); opacity: .55; } 50% { transform: translate(20px, 0) scale(1); opacity: 1; } 75% { transform: translate(10px, 3px) scale(1.28); opacity: 1; } 100% { transform: translate(0, 0) scale(1); opacity: 1; } }
@keyframes msc-bounce-open-l { 0%, 100% { transform: translateX(10px); } 35%, 65% { transform: translateX(0); } }
@keyframes msc-bounce-open-r { 0%, 100% { transform: translateX(10px); } 35%, 65% { transform: translateX(20px); } }
@keyframes msc-bounce-open-m { 0%, 30%, 70%, 100% { transform: translate(10px, 0) scale(1, 1); } 42% { transform: translate(10px, -9px) scale(.9, 1.1); } 52% { transform: translate(10px, -9px) scale(1, 1); } 62% { transform: translate(10px, 0) scale(1.2, .8); } }
@keyframes msc-bounce-draw { 0% { transform: translate(0, 0); opacity: 0; } 6% { opacity: 1; } 12.5% { transform: translate(2.5px, -5.25px); } 25% { transform: translate(5px, -9px); } 37.5% { transform: translate(7.5px, -11.25px); } 50% { transform: translate(10px, -12px); } 62.5% { transform: translate(12.5px, -11.25px); } 75% { transform: translate(15px, -9px); } 87.5% { transform: translate(17.5px, -5.25px); } 94% { opacity: 1; } 100% { transform: translate(20px, 0); opacity: 0; } }
@keyframes msc-bounce-trace { 0% { stroke-dashoffset: 40; opacity: .7; } 70% { stroke-dashoffset: 0; opacity: .7; } 100% { stroke-dashoffset: 0; opacity: 0; } }
@keyframes msc-bounce-swap-a { 0%, 15% { transform: translate(0, 0); } 32% { transform: translate(10px, -11px); } 50%, 65% { transform: translate(20px, 0); } 82% { transform: translate(10px, -11px); } 100% { transform: translate(0, 0); } }
@keyframes msc-bounce-swap-b { 0%, 15% { transform: translate(20px, 0) scale(1); } 32% { transform: translate(10px, 2px) scale(.8); } 50%, 65% { transform: translate(0, 0) scale(1); } 82% { transform: translate(10px, 2px) scale(.8); } 100% { transform: translate(20px, 0) scale(1); } }
@keyframes msc-bounce-nod { 0%, 44%, 58%, 94%, 100% { transform: translate(10px, 0) scale(1, 1); } 50%, 97% { transform: translate(10px, 0) scale(1.2, .78); } }
@keyframes msc-bounce-gather-l { 0% { transform: translateX(0) scale(1); opacity: 1; } 55% { transform: translateX(10px) scale(1); } 70% { transform: translateX(10px) scale(1.35); opacity: 1; } 100% { transform: translateX(10px) scale(0); opacity: 0; } }
@keyframes msc-bounce-gather-m { 0% { transform: translateX(10px) scale(1); opacity: 1; } 55% { transform: translateX(10px) scale(1); } 70% { transform: translateX(10px) scale(1.35); opacity: 1; } 100% { transform: translateX(10px) scale(0); opacity: 0; } }
@keyframes msc-bounce-gather-r { 0% { transform: translateX(20px) scale(1); opacity: 1; } 55% { transform: translateX(10px) scale(1); } 70% { transform: translateX(10px) scale(1.35); opacity: 1; } 100% { transform: translateX(10px) scale(0); opacity: 0; } }

@media (prefers-reduced-motion: reduce) {
  .msc-bounce .msc-bounce-ball, .msc-bounce .msc-bounce-ball > i, .msc-bounce-trace path { animation: none !important; }
  .msc-bounce .msc-bounce-ball:nth-child(1) { transform: translateX(0); }
  .msc-bounce .msc-bounce-ball:nth-child(2) { transform: translateX(10px); }
  .msc-bounce .msc-bounce-ball:nth-child(3) { transform: translateX(20px); }
  .msc-bounce-trace { display: none; }
}
```

**不要**给球或轨迹加 `filter`（iPad Safari 每帧重算滤镜会卡，见 `paper.css` 注释）。

---

## 5. 接线

1. `WorkingLineTranscript.tsx:611`、`ExplainPage.tsx:414`、`SolvePage.tsx:663`：把当前 pool / phase 传给 `useBounceMotion`，得到 `motion` 传给 `<BounceDots motion={motion} />`。现有的 phase 从哪来：`grep -rn "StatusPhrase\|statusPhase" src` 找到传给 `StatusPhrase` 的那个值，用同一个。
2. `drawing`：R1-01 的流式片段里最后一个 diagram 片段 `closed === false` 时为 true。
3. `afterStudentAnswer`：做题会话里，这次请求之前的最后一条消息 `role === "user"` 且不是开题消息（即已经有 ≥ 1 条 assistant 消息）。
4. `answerStarted`：现有「第一个回答字」的时机（`thinkingProgress.ts` 的 `end()` 被调用处）。
5. 删除 `theme.css` 第 174 行 `.msc-line-item-pending[data-presence="exit"] .msc-bounce { animation: msc-dots-gather … }` 和 `@keyframes msc-dots-gather`，退场改由 `gather` 负责。

---

## 6. 验收

- Playwright 逐个设 `data-motion` 截 3 帧（0ms / 1/3 周期 / 2/3 周期），对照 `2c` 的大样；`md` 尺寸（`scale(1.3)`）同样检查。
- 串起来：做题一轮里依次看到 读题 → 想 → （学生回答后）对一对 → 写好了；带图的回答里中间出现 画图。
- 最短停留：用假事件 100ms 内连发 3 个阶段，只看到第 1 个和第 3 个，且第 1 个 ≥ 800ms。
- 减少动态效果下三颗静止点 + 文字切换。
- iPad Safari 滚动对话时帧率不下降（Performance 面板截图）。

## 实施记录 · R1-7（2026-10-08，本地）

- 完成七种动作及现有启动、做题、聊天、讲题、批量检查的真实阶段接线。保留原 think 关键帧、三色和 md 尺寸；新增轨迹使用附件路径，无滤镜。800ms 最短停留只保留最新待切状态，首个可见回答直接收拢 600ms；中断、卸载和新请求清理旧计时器。
- 按附件语义收窄示例函数：只有做题里的学生后续作答使用 `afterStudentAnswer`，普通聊天追问保持 think。讲题首次结果直接进入 finalizing、以及保留旧反馈的重查，都跟随本次检查状态。未增加书本/搜索工具事件。
- `npm run verify` 实际退出 0：1,732 项测试、四套类型检查、生产构建通过；`git diff --check` 通过。专项核心及实际组件回归共 26 项。初轮两项旧源码断言已更新到新的 pending 生命周期，之后完整重验通过。
- 已实际查看附件 2c、七种动作日夜三帧和两种尺寸、实际 Chrome 减少动态效果截图。完整应用中英 × 日夜 × 390/1280 八组通过；另验做题追问、讲题初次等待、停止确认的取消与确认、重复按键及完整请求录屏三帧。证据在 `docs/verification/handoff-r1/r1-7/`，完整日志在本次任务 `evidence/r1-7-final-verify.log`。
- 测试账号与模型响应均为合成数据，未运行付费模型；ffmpeg 缺失，保留三帧，未声称生成视频。iOS 键盘/VoiceOver 和 iPad Safari 帧率仍需真机。首次讲题图形反馈的独立审查修复留到紧接的最终审查批；不推送或上线。
