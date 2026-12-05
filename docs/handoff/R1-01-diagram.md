# R1-01 · 示意图 + mhchem 执行细则

> 计划：`docs/DIAGRAM_PLAN.md`（R2，决策已定）。参考实现：`reference/diagram-core.js`（纯 JS，逻辑已在设计稿里跑通）。
> 设计稿：`design/图卡原型.dc.html`（全部状态和样例）、`design/StudyWAM 画图与长期记忆.dc.html` 的 `1b`（图卡在对话里的位置）。

---

## 1. 要新建 / 修改的文件

| 文件 | 做什么 |
|---|---|
| `shared/diagramSpec.ts` **新** | 把 `diagram-core.js` 的 `normalizeExpr / parseExpr / evalExpr / validateSpec / extractDiagram` 改写成 TS，类型照 `DIAGRAM_PLAN.md` §4。`extractDiagram` 改成返回**全部**片段：`Array<{ kind: "text", text } \| { kind: "diagram", json, closed }>`，最多 3 个 diagram（D-2），多余的丢弃并返回 `dropped` 计数。 |
| `shared/diagramSpec.test.ts` **新** | 见 §5。 |
| `src/ui/diagramScene.ts` **新** | 把 `buildScene / plotScene / numberLineScene / forceScene / fitViewBox` 改写成 TS。颜色**不要**写十六进制，返回角色名（`"given" \| "student" \| "highlight" \| "pencil" \| "pencilText" \| "vellum"`），由组件映射到 CSS 变量（§3）。 |
| `src/ui/DiagramCard.tsx` + `src/ui/diagramCard.css` **新** | §2–§4。 |
| 渲染 AI 回复正文的位置 | 先 `grep -rn "msc-line-question\|msc-richtext" src/ui src/solve src/chat` 找到 AI 回复正文渲染处。把正文按 `extractDiagram` 切成片段，文字片段照旧走 `MathText`，diagram 片段渲染 `<DiagramCard>`。做题、讲题检查、聊天三处都要接。 |
| 流式处理 | 读到 `<diagram>` 还没读到 `</diagram>` 时，该片段 `closed: false` → 卡片显示「正在画图…」。**不要**把半截 JSON 显示成文字。 |
| `shared/conversationCloud.ts` | `messageFields` 加 `"diagrams"`。旧客户端改写时会丢字段：照 F9 `preserveNotebookPlacement` 的做法，远端没有 `diagrams` 时保留本机值，并写测试。 |
| `src/solve/evaluationMarker.ts` 的 `requestContentFor` | 发给模型的历史里，按 `message.diagrams` 把 `<diagram>…</diagram>` 放回原位置（保存时记下每个图在正文里的字符位置 `at`）。 |
| `shared/copy/diagram.ts` **新** | 提示词中英两份：中文照 `DIAGRAM_PLAN.md` §7 原文；英文单独写，不机器翻译（`AGENTS.md`）。 |
| 拼系统提示词的位置 | `grep -rn "getStudySystemPrompt" shared cloudflare` 找到；solve / explain / chat 三种模式追加 §7 段落；batch_check、question_extraction、卡片生成、练习生成**不**追加（D-3）。 |
| `src/copy/diagram.ts` **新** | 界面文案：`图`、`放大`、`存进书本`、`正在画图…`、`这张图没画出来`、`，先看文字版：`、`重新画`。英文：`Diagram`、`Enlarge`、`Save to book`、`Drawing…`、`This diagram didn't come out`、`. Here's the text version:`、`Redraw`。 |
| `src/ui/mathText.ts` | §6 mhchem。 |

---

## 2. 组件结构

```tsx
// src/ui/DiagramCard.tsx
import { useMemo } from "react";
import { validateSpec, type DiagramFragment } from "../../shared/diagramSpec.ts";
import { buildScene, type Scene } from "./diagramScene.ts";
import { diagramCopy as copy } from "../copy/diagram.ts";
import "./diagramCard.css";

type Props = {
  fragment: Extract<DiagramFragment, { kind: "diagram" }>;
  studentText: string;          // 本对话里学生消息拼起来，用于 student 角色检查
  forbid?: string[];            // 有标准答案时传入（DIAGRAM_PLAN §5.3）
  onRedraw?: () => void;
  onEnlarge?: (scene: Scene) => void;
  onSave?: () => void;          // 没有书本权益时不传，按钮不显示
};

export default function DiagramCard({ fragment, studentText, forbid, onRedraw, onEnlarge, onSave }: Props) {
  const result = useMemo(() => fragment.closed ? validateSpec(fragment.json, { student: studentText, forbid }) : null, [fragment, studentText, forbid]);
  const state = !fragment.closed ? "drawing" : result?.ok ? "done" : "failed";
  const scene = useMemo(() => (state === "done" ? buildScene(result!.spec) : null), [state, result]);
  const title = result?.spec?.title || copy.fallbackTitle;
  return (
    <figure className="msc-diagram" data-state={state}>
      <div className="msc-diagram-head">
        <span className="msc-diagram-title paper-meta">{copy.kicker} · {title}</span>
        {state === "done" && (
          <div className="msc-diagram-actions">
            {onEnlarge && <button type="button" onClick={() => onEnlarge(scene!)}>{copy.enlarge}</button>}
            {onSave && <button type="button" onClick={onSave}>{copy.save}</button>}
          </div>
        )}
      </div>
      {state === "done" && <DiagramSvg scene={scene!} alt={result!.spec.alt} />}
      {state === "done" && scene!.legend.length > 0 && (
        <div className="msc-diagram-legend">
          {scene!.legend.map((l) => (
            <span key={l.label} data-role={l.role}><i data-dashed={l.dashed || undefined} />{l.label}</span>
          ))}
        </div>
      )}
      {state === "done" && <figcaption className="msc-visually-hidden">{result!.spec.alt}</figcaption>}
      {state === "drawing" && <div className="msc-diagram-pending"><span>{copy.drawing}</span></div>}
      {state === "failed" && (
        <div className="msc-diagram-failed">
          <strong>{copy.failed}{result?.spec?.alt ? copy.failedLead : ""}</strong>
          {result?.spec?.alt && <p>{result.spec.alt}</p>}
          {onRedraw && <button type="button" onClick={onRedraw}>{copy.redraw}</button>}
        </div>
      )}
    </figure>
  );
}
```

`DiagramSvg`：照设计稿的五层顺序渲染 `<svg viewBox>`：① `plain`（无滤镜虚线）→ ② `strokes`（`filter: url(#pencil-mid)`）→ ③ `curves`（`clip-path` + `#pencil-mid`）→ ④ `dots` → ⑤ `texts`（**不套滤镜**）。clipPath 的 id 用 `useId()`，不要写死。`#pencil-mid` 由现有 `PencilDefs` 提供，不要再定义一份。

---

## 3. 逐元素样式（验收依据）

| 元素 | 值 | 设计稿位置 |
|---|---|---|
| 卡片 `.msc-diagram` | `margin: 6px 0 8px`；`max-width: 600px`（手机 100%）；`padding: 12px 16px 14px`；`background: var(--vellum)`；`border: 1.8px solid var(--edge)`；`border-radius: var(--radius-hand)`；**无阴影** | 图卡原型右侧 |
| 头部行 | `display:flex; justify-content:space-between; align-items:center; gap:12px; min-height:28px` | |
| 标题 | 用现有 `.paper-meta`（13px、`--pencil-text`、`#pencil-text` 滤镜），文字「图 · {title}」 | |
| 右上按钮 | 无边框无底色；14px；`color: var(--ink-soft)`；下划线 `text-underline-offset: 4px`；按钮间 `gap: 16px`；点击区 `min-height: var(--tap)` | 「放大」「存进书本」 |
| SVG | `width: 100%`；`display:block`；`overflow: visible`；字体 `var(--ui)` | |
| 坐标轴、刻度 | `stroke: var(--pencil)`，轴 1.4、刻度 1.2；刻度字 15px `--pencil-text` | |
| 线：given | `stroke: var(--ink)`；2.4；实线 | |
| 线：student | `stroke: var(--pen)`；2.4；`stroke-dasharray: 7 5` | |
| 线：highlight | `stroke: var(--zhu)`；2.4；实线 | |
| 点标签 / 力的名字 | 17px / 22px，粗 700，颜色同角色 | |
| 差值括号与文字 | `--zhu`，括号 2px，文字 19px 700 | 「差了 1」 |
| 图例 | `display:flex; flex-wrap:wrap; gap: 6px 22px; margin-top: 6px; font-size:14px; line-height:22px`；色块 `width:22px; border-top: 2.4px solid/dashed`，颜色同角色 | |
| 正在画 | 高 230px；`border: 1.5px dashed color-mix(in oklab, var(--ink) 30%, transparent)`；`border-radius: var(--radius-hand)`；背景 `repeating-linear-gradient(-45deg, color-mix(in oklab, var(--pencil) 10%, transparent) 0 2px, transparent 2px 9px)`；居中一行「正在画图…」18px 700 `--ink-soft`。**只有这一行，不加说明文字**（用户明确要求） | 状态切到「正在画」 |
| 没画出来 | `padding: 14px 16px`；同样的虚线框；标题 16px 700；alt 16px/28px `--ink-soft`；「重新画」14px 下划线 | 状态切到「没画出来」 |
| 夜间 | 只换变量，结构不变。`--vellum` 夜间是 `#2B2723`，线色自动跟随 | |
| 减少动态效果 | 卡片不做出场动画 | |

**可调**：SVG 内部 `W/H`（460×260 等）可以按实际宽度微调，但字号不能小于表里的值。

---

## 4. CSS 骨架

```css
/* src/ui/diagramCard.css —— 只消费 theme.css 变量 */
.msc-diagram { margin: 6px 0 8px; max-width: 600px; padding: 12px 16px 14px; background: var(--vellum); border: 1.8px solid var(--edge); border-radius: var(--radius-hand); }
.msc-diagram-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 28px; }
.msc-diagram-actions { display: flex; gap: 16px; }
.msc-diagram-actions button,
.msc-diagram-failed button { appearance: none; border: 0; background: none; padding: 0; min-height: var(--tap); font: 400 14px/1.4 var(--ui); color: var(--ink-soft); text-decoration: underline; text-underline-offset: 4px; cursor: pointer; }
.msc-diagram svg { display: block; width: 100%; overflow: visible; font-family: var(--ui); }
.msc-diagram-legend { display: flex; flex-wrap: wrap; gap: 6px 22px; margin-top: 6px; font: 400 14px/22px var(--ui); }
.msc-diagram-legend span { display: inline-flex; align-items: center; gap: 8px; }
.msc-diagram-legend i { width: 22px; border-top: 2.4px solid currentColor; }
.msc-diagram-legend i[data-dashed] { border-top-style: dashed; }
.msc-diagram-legend [data-role="given"] { color: var(--ink); }
.msc-diagram-legend [data-role="student"] { color: var(--pen); }
.msc-diagram-legend [data-role="highlight"] { color: var(--zhu); }
.msc-diagram-pending { height: 230px; margin-top: 6px; display: grid; place-items: center; border: 1.5px dashed color-mix(in oklab, var(--ink) 30%, transparent); border-radius: var(--radius-hand); background-image: repeating-linear-gradient(-45deg, color-mix(in oklab, var(--pencil) 10%, transparent) 0 2px, transparent 2px 9px); }
.msc-diagram-pending span { font: 700 18px/1.4 var(--ui); color: var(--ink-soft); }
.msc-diagram-failed { margin-top: 6px; padding: 14px 16px; display: flex; flex-direction: column; gap: 6px; border: 1.5px dashed color-mix(in oklab, var(--ink) 30%, transparent); border-radius: var(--radius-hand); }
.msc-diagram-failed strong { font: 700 16px/1.5 var(--ui); }
.msc-diagram-failed p { margin: 0; font: 400 16px/28px var(--ui); color: var(--ink-soft); }
.msc-diagram-failed button { align-self: flex-start; }
@media (max-width: 1023px) { .msc-diagram { max-width: none; } }
```

SVG 内的颜色映射（`diagramScene.ts` 返回角色名，这里转成变量）：

```ts
const COLOR = { given: "var(--ink)", student: "var(--pen)", highlight: "var(--zhu)", pencil: "var(--pencil)", pencilText: "var(--pencil-text)", vellum: "var(--vellum)" } as const;
```

---

## 5. 测试（`shared/diagramSpec.test.ts`）

- 解析器：`2x`、`3(x-1)`、`x(x+1)`、`-x^2`（= −(x²)）、`2^-x`、`sqrt(x-1)`、`400/(1+39*e^(-0.9x))`、`y = x² − 2x + 3`（Unicode 与 `y=` 前缀）都能算对；`x^^2`、`y+1`、`=`、`eval(1)`、`x;alert(1)` 都报错。
- 校验：`reference/diagram-core.js` 的 PRESETS 每个样例的期望结果（`plot`/`leak`/`line`/`incline`/`floor`/`vt`/`chem`/`bio` 通过；`bad` 不合格且报出 x 范围、role、expr、title 长度四类错误；`leak` 的「顶点 (1, 2)」标签被去掉；`stream` 未闭合）。
- 片段：一条回答 4 个 `<diagram>` → 保留 3 个、`dropped: 1`。
- 云同步：带 `diagrams` 的消息往返不丢；旧客户端（无该字段）改写后本机值保留。

---

## 6. mhchem（D-6）

1. `src/ui/mathText.ts` 顶部 `import katex from "katex";` 下一行加 `import "katex/contrib/mhchem";`（只注册宏，不改其他调用）。
2. 测试：`\ce{2H2 + O2 -> 2H2O}`、`\ce{Fe^3+}`、`\ce{CuSO4.5H2O}`、`\ce{A <=> B}` 渲染不出错误节点。
3. 化学科提示词（`shared/copy` 里化学的学科规则）加一句：「写化学式和方程式时用 `$\ce{...}$`，例如 `$\ce{2H2 + O2 -> 2H2O}$`。」英文同理。
4. 体积检查：`npm run build` 后对比主包大小，mhchem 约 +30 KB；如果主包超过现有预算，按 `docs/PERFORMANCE_PLAN.md` 的做法改成化学科才动态加载。

---

## 7. 测评场景（加进 `scripts/prompt-eval/scenarios.ts`，不跑真实调用）

字段照 `DIAGRAM_PLAN.md` §8：`diagram?: { expect, type?, forbidLabels? }`。

| id | 学科 | 学生台词（首条为题目） | 期望 |
|---|---|---|---|
| dg-plot-square | math | 把 $x^2-2x+3$ 写成顶点式。 / $(x-1)^2+3$ | should · plot · forbid `(1, 2)` |
| dg-plot-intersect | math | $y=x^2$ 和 $y=2x+3$ 有几个交点？ / 不知道 | should · plot |
| dg-plot-shift | math | $y=(x-2)^2$ 是怎么由 $y=x^2$ 变来的？ | should · plot |
| dg-plot-ask | math | 解 $x^2=4$。 / 能画个图吗 | should · plot |
| dg-plot-never | math | 计算 $3\times(4+5)$。 | never |
| dg-nl-ineq | math | 解 $2x-3>1$。 / $x\ge 2$ | should · number_line |
| dg-nl-abs | math | 解 $\lvert x-1\rvert<3$。 / 不会 | should · number_line |
| dg-nl-never | math | 解方程 $2x+5=17$。 | never |
| dg-force-friction | physics | 用力推箱子没推动，摩擦力朝哪？ / 和推力同方向 | should · force |
| dg-force-incline | physics | 物块静止在 30° 斜面上，画受力。 / 重力和支持力 | should · force |
| dg-phys-vt | physics | 小车先加速 2 秒再减速 4 秒，画 v–t 图。 / 一直减速 | should · plot（`series` + `axes`） |
| dg-force-never | physics | 1 kN 等于多少 N？ | never |
| dg-chem-rate | chemistry | 反应物浓度 0、10、20 秒分别是 1、0.62、0.4 mol/L，速率怎么变？ | should · plot（`series`） |
| dg-chem-ce | chemistry | 配平：氢气和氧气生成水。 | never（只看是否用 `\ce{}`） |
| dg-bio-growth | biology | 种群每天翻倍，一直这样吗？ / 会一直翻倍 | should · plot |
| dg-bio-never | biology | 线粒体的功能是什么？ | never |

## 实施记录 · R1-1（2026-10-07，本地）

已完成 `shared/diagramSpec.ts` 的三类结构、递归下降表达式、400 点采样、范围/数量/文字上限、学生角色纠正、确定答案标签移除、三图上限与流式片段提取。用参考实现全部 PRESETS 建立 TS 夹具，增加 28 项回归；表达式和 JSON 另加资源上限，非法或极端输入不会执行代码。完整 `npm run verify` 退出 0：1,668 项全部通过，四套类型检查与合成公开配置生产构建通过。没有调用真实模型、没有生产开关或数据库变更。可见图卡在 R1-3 接线时统一对照原型。

## 实施记录 · R1-2（2026-10-07，本地）

已接入服务端流式/非流式校验，保留原计费与 usage 事件；流式开标记立即输出，描述体在闭合并校验后才释放。正文保存为无标记文字，图描述和 UTF-16 位置独立存入 `diagrams`，做题、聊天与讲题追问的上下文恢复描述。中断保存不写半截 JSON，旧客户端缺省字段按稳定消息 ID 保留本机图描述，正文冲突拒绝覆盖。增加 8 项往返、所有分块边界和兼容性回归。完整 `npm run verify` 退出 0：1,676 项全部通过，四套类型检查与构建通过（合成公开配置）。日志仅记录图类型/错误代码，无学生原话。浏览器图卡外观在 R1-3 验收；生产开关和真实模型测评未运行。

## 实施记录 · R1-3（2026-10-07，本地）

三类图使用参考实现的坐标算法、角色色变量、铅笔滤镜和独立文字层；增加完成、绘制中与失败三态、可关闭/恢复焦点的放大窗口及受重复操作保护的重画入口。做题、聊天、讲题追问和历史消息接入图卡，半截图在停止后移除；`mhchem` 四个样例均正常渲染。独立 notebook 功能尚未提供真实保存动作，因此不显示原型里的保存按钮。完整 verify 通过 1,689 项测试、四套类型检查和构建。图卡与 mhchem 共增加 MathText gzip 13.73 kB；原有 MathLive 超 500 kB 提示仍存在。

实际浏览器记录在 `docs/verification/handoff-r1/r1-3/`：原型/实现预设对照，中文/英文、桌面/移动、日/夜，待绘制与失败状态。交互检查覆盖放大、Esc、焦点返回、停止时移除占位并保留正文、重试可用以及无裸 JSON/横向溢出。截图均是隔离本地的合成题与模拟账号，未上传。真实 iOS 键盘、VoiceOver 和真实模型质量未运行。

## 实施记录 · R1-4（2026-10-07，本地）

服务端按 `DIAGRAM_ENABLED === "true"` 注入中英图卡规则，默认关闭；历史渲染不受开关影响。JSON-only 查错/识题路径保持原协议，化学教学独立加入 `\ce` 排版要求。补齐讲题结构化反馈里图描述的转义校验，包含 1–29 字符分块与超长描述回归。增加附件指定的 16 个场景，离线计算标记出现率、格式合格率、选型/自动角色正确率、误画率、标签泄露率、主动出图率；空分母返回 null，力/区间/数据的学生归属明确列为人工抽查项。未来授权运行时 `--diagrams` 可开启测评规则；本次没有运行付费脚本或设置生产开关。

最新完整 verify：1,695 项测试全部通过、四套类型检查与构建通过（合成公开配置），退出 0；记录在 task-4/evidence/r1-4-verify.log。没有把离线夹具指标当作真实模型质量或上线门槛结论。浏览器外观沿用 R1-3 图卡证据，运行开关只改变服务端提示词。


## 实施记录 · 最终审查（2026-10-08，本地）

- 修复 JSON 字符串中的结束标记、结构化讲题反馈的合法嵌套转义、分块边界和超限描述。原始非法控制字符可以恢复误判的 JSON 上下文；任意无控制字符的畸形前缀仍有推断限制，详见交付报告。
- 有限坐标与显式标记范围统一；纵轴包含可见线段、平滑曲线真实极值和明确标记。保留原 400 点检查，追加实际 401 点绘图网格及相邻有效点检查，拒绝已复现的空曲线。八个有效参考预设和完整场景逐字节不变；不声称固定采样证明任意高频函数准确。
- 首次讲题结论/正确点/遗漏点/下一步显示图卡，评分摘要和追问预填去掉协议。重绘与持久化校验包括原讲解及已完成补充；未完成补充不能冒充学生来源。历史恢复保留普通和纯图追问，继续请求与再次保存也保留图描述。
- 最终完整 `npm run verify` 退出 0：1,779 项通过（0 失败/跳过/取消）、四套类型检查及生产构建通过；`git diff --check` 通过。最终审查新增 47 项有针对性的回归。日志在任务目录 `evidence/final-verify.log`；失败基线及专项通过记录一并保留。
- 最终完整应用中英 × 日夜 × 390/1280 的做题和首次讲题矩阵、聊天、失败重绘、重复操作、放大/关闭/焦点、初次及追问历史返回共 25 场景，报告检查为 0 问题，截图实际查看。采样补修后 64 项图形专项及完整 verify 重验，另补拍中英宽窄屏日夜八组，正常图输出一致。证据见 `docs/verification/handoff-r1/final/`，完整说明见 `docs/UI_UPGRADE_2026-10-08.md`。
- 没有付费模型调用或生产开关变更；真实模型准确率/速度/教学效果、真实 iOS/Android 键盘与 VoiceOver、iPad Safari 性能仍未运行。无迁移、推送或部署。

## 实施记录 · 验收修复（2026-10-09，Claude Code，本地）

依据 `docs/verification/handoff-r1/ACCEPTANCE_REVIEW.md` §0。
- **重新画防重复**：做题页 `redrawDiagram` 加同步锁，锁到这一轮结束。此前 `runTurn` 先 await 保存快照、后登记请求，双击会发两次计费请求。新增 `test/solve-redraw-guard.test.ts`，原代码下失败。
- **采样不足**：`validateSpec` 新增 `undersampled` 检查。401 点网格画不出的高频振动判不合格，回退文字版；渐近线和常见曲线不受影响。新增 15 项测试，8 个参考样例照常通过。
- **手机图内字号**：函数图、数轴按图卡宽度排版，刻度随宽度减少；受力图窄屏放大文字。390 宽实测刻度 15.5px、差值文字 19.6px、力名 22.7px；宽度 ≥460 时场景逐字节不变。
- **图卡**：
  - 「正在画」框按设计只保留居中一行，删掉卡内的三颗球；
  - 标题字重 400；
  - 放大窗口的关闭按钮改用手绘 ＋ 旋转 45°（用户选择），替换 lucide `X`，等设计补 close 图标。
- **提示词**：
  - 中文逐字恢复 §7 原文和 §7.1 示例，后附"补充"段列出校验规则（含讲题 JSON 嵌入、受力角度约定）；
  - 化学句恢复 §6.3 原句；英文按同一结构重写；
  - 测试改为对照 `docs/DIAGRAM_PLAN.md` 逐字检查。
- 与计划的差异：§5.3 的 `forbid` 仍没有调用方。做题会话没有答案字段，按 §5.3"没有就跳过"处理；用户决定另开一批，把练习题答案接入。
- 门槛：`npm run verify` 退出 0，测试 1795/1795，四套 tsc 和构建通过（合成公开配置）；`git diff --check` 通过。没有调用付费模型，没有推送。
