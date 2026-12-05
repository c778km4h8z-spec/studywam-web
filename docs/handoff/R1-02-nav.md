# R1-02 · 导航：最近 10 条 + 手机抽屉 执行细则

> 设计稿：`design/StudyWAM 专项书本.dc.html` → `3a`（电脑）、`3b`（手机主界面）、`3c`（手机抽屉）。`2a` `2b` 的侧栏同样带「最近」。
> 改动范围：`src/app/AppShell.tsx`、`src/desktop-shell.css`、`src/paper-shell.css`、`src/paper-solve.css`、`src/msc-theme.css`（只删 dock 相关）、新文件 `src/app/RecentHistory.tsx`、`src/app/MobileDrawer.tsx`、`src/app/navDrawer.css`、`src/copy/shell.ts`。

---

## 1. 行为

1. **数据**：最近 10 条 = 现有历史记录（做题、讲题、聊天三种合并）按 `updatedAt || createdAt` 倒序取前 10。和 `HistoryPage` 的综合视图同一个排序（`HistoryPage.tsx` 第 70 行附近），**抽成一个共用函数** `recentHistory(sessions, limit)` 放在 `src/history.ts`，两处都用它。
2. **标题**：`session.title`，没有就用 `fallbackHistoryTitle(session)`；单行，超出省略号。
3. **图标**（只用 `handIconPaths.ts` 现有路径）：会话属于某本书本（`session.notebookId` 有值）→ `books`；否则按 `historyTypeForSession`：`solve` → `pencil`，`explain` → `check`，`chat` → `chat`。
4. **点击**：和历史页「继续」一样，调用现有 `onContinueHistorySession(session)`；手机上同时关闭抽屉。
5. **当前项**：正在打开的会话（当前 session id 相同）加粗、墨色。
6. **「全部记录」**：跳到现有 `history` 路由（历史页保留 30 条，规则不变）。
7. **空状态**：没有记录时整段「最近」不显示，不放占位文字。
8. **权益**：和历史页一致；免费账号也显示（历史记录本来就有）。

---

## 2. 电脑侧栏（≥ 1024px，设计稿 3a）

结构：品牌 → 主导航（不变）→ **最近**（新）→ 本次会话进度（现有 `SidebarSessionProgress`，保持 `margin-top: auto` 在最底）。

| 元素 | 值 |
|---|---|
| 侧栏整体 | 现有样式不变，只改：`gap: 26px → 22px`；`padding-bottom: 26px → 18px` |
| 「最近」区块 | `flex: 1 1 auto; min-height: 0; display:flex; flex-direction:column; overflow-y:auto; scrollbar-width:none`；底部 24px 渐隐：`mask-image: linear-gradient(to bottom, #000 calc(100% - 24px), transparent)`（只在内容溢出时加，用 `data-overflow` 判断） |
| 小标题「最近」 | `padding: 0 12px 4px`；用现有 `.paper-meta`（13px、`--pencil-text`、`#pencil-text`） |
| 每一行 | `display:flex; align-items:center; gap:10px; min-height:34px; padding:0 12px`；字 15px `var(--ink-soft)`、400；hover 背景 `color-mix(in oklab, var(--ink) 6%, transparent)`（同现有 `.msc-sidebar-item:hover`） |
| 当前行 | `color: var(--ink); font-weight: 700`；**不加**下划线笔画（笔画只给主导航） |
| 行图标 | 17px；`stroke-width: 1.7`；`opacity: .85` |
| 「全部记录」 | `padding: 6px 12px 0`；14px `--ink-soft` 下划线 `text-underline-offset: 4px` |
| 焦点 | `outline: var(--focus); outline-offset: -2px` |

---

## 3. 手机主界面（< 1024px，设计稿 3b）

1. **删除 dock**：`AppShell` 里 `<MobileDock …/>` 不再渲染；`msc-theme.css` / `paper-shell.css` 里 `.msc-tabs`、`.msc-tabs-surface`、`.msc-tab*`、`.msc-badge` 的规则删掉；`paper-solve.css` 里 `.msc-app:has(.paper-solve-page.is-active) > .msc-tabs { display: flex; }` 和 `padding-bottom: var(--msc-dock-clearance)` 删掉；`--msc-dock-clearance` 改为 `calc(16px + var(--msc-safe-bottom))`（保留变量名，其他地方还在用）。`grep -rn "msc-dock-clearance\|msc-tabs\|MobileDock" src` 确认没有残留。
2. **顶栏**（`.msc-header` 手机版）从左到右：**三道线按钮** → **＋ 按钮** → 字标 → 右侧科目切换（现有 header controls，不改）。

| 元素 | 值 |
|---|---|
| 顶栏 padding | `calc(10px + var(--msc-safe-top)) max(16px, var(--msc-safe-right)) 12px max(10px, var(--msc-safe-left))` |
| 三道线按钮 | 46×46，无边框无底色；图标见下方 SVG（26×22），`stroke: var(--ink)`，`#pencil-rough` 滤镜；`aria-label` 「打开导航」/「Open navigation」；`aria-expanded` |
| ＋ 按钮 | 44×46；图标见下方 SVG（20×20）；`aria-label`「新开一题」/「New problem」；点击 = 现有「做题」主导航的新题入口（回到做题首页并清空当前会话，**沿用现有确认逻辑**：正在生成时弹现有的中断确认） |
| 字标 | 现有 `WordmarkLogo`，`font-size: 24px`；与 ＋ 间距 4px |
| 有未读复习角标 | 三道线按钮右上角 8px 朱色圆点（`--zhu`），复习数 > 0 时显示；读屏文字「有 3 道要复习」 |

三道线（手绘，长、中、短）：

```tsx
<svg width="26" height="22" viewBox="0 0 26 22" aria-hidden="true" className="paper-pencil-wave">
  <path d="M2.5 4.2 C9 3.6 16 4.6 23.5 3.9" fill="none" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round" />
  <path d="M2.5 11.3 C8 10.7 14 11.6 21 11" fill="none" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round" />
  <path d="M2.5 18.2 C6 17.7 10 18.5 13.5 18" fill="none" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round" />
</svg>
```

＋：

```tsx
<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" className="paper-pencil-wave">
  <path d="M12 4.5 C12.2 9 11.9 14.5 12.1 19.5" fill="none" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round" />
  <path d="M4.5 12.1 C9 11.8 14.5 12.2 19.5 11.9" fill="none" stroke="var(--ink)" strokeWidth="2.1" strokeLinecap="round" />
</svg>
```

（`.paper-pencil-wave` 已经带 `filter: url(#pencil-rough)` 和 `will-change`，直接复用。）

---

## 4. 手机抽屉（设计稿 3c）

| 元素 | 值 |
|---|---|
| 遮罩 | `position: fixed; inset: 0; background: color-mix(in oklab, var(--ink) 30%, transparent)`；点击关闭 |
| 抽屉 | `position: fixed; left: 0; top: 0; bottom: 0; width: min(318px, 84vw)`；背景同电脑侧栏（`--notebook` + 28px 横线）；右边缘撕纸 `clip-path` 照抄 `paper-shell.css` 里 `.msc-desktop-sidebar` 的 polygon；`padding-top: var(--msc-safe-top)` |
| 顶部行 | `padding: 12px 14px 14px 22px`；左字标 28px；右搜索按钮 46×46（图标路径见下），点击跳历史页并聚焦搜索框 |
| 主导航 | 现有 `PRIMARY_NAV_ITEMS`，`padding: 0 12px`；每项 `gap:14px; min-height:46px; padding:0 10px; font-size:19px`；颜色、当前项笔画、角标、锁 **照搬电脑侧栏**（同一组件，传 `variant="drawer"` 只改尺寸） |
| 「最近」 | `padding: 14px 12px 0`；小标题同电脑；每行 `gap:12px; min-height:44px; padding:0 10px; font-size:17px`；图标 19px；区块可滚动，超出用同样的底部渐隐 |
| 底部 | 固定在抽屉底：`padding: 12px 18px calc(12px + var(--msc-safe-bottom)); border-top: 1px solid var(--rule); background: var(--notebook)`；一个满宽主按钮「＋ 新开一题」：现有 `.msc-btn.msc-btn-primary`（墨底、铅笔外框 `::after`），`min-height: 48px; font-size: 16px` |
| 打开动画 | 抽屉 `transform: translateX(-100%) → 0`，`var(--dur-slow)` `var(--ease-out)`；遮罩 `opacity 0 → 1`，`var(--dur)`；关闭反向用 `var(--ease-in)`；`prefers-reduced-motion` 下不移动，只淡入 |
| 关闭方式 | 点遮罩、按 Esc、在抽屉上向左滑 > 60px、点任何一项后 |
| 焦点 | 用现有 `src/ui/useModalFocus.ts`：打开时焦点进抽屉第一项，Tab 不出抽屉，关闭后回到三道线按钮；`role="dialog" aria-modal="true" aria-label="导航"` |
| 键盘弹出 | 抽屉打开时先 `blur` 当前输入框，避免 iOS 键盘顶着抽屉 |

搜索图标路径（手绘风格，和 `handIconPaths.ts` 同一画法，加进该文件命名为 `search`）：

```ts
"search": [
  "M10.6 3.8 C14.6 3.7 17.5 6.7 17.4 10.6 C17.5 14.5 14.5 17.5 10.6 17.4 C6.7 17.5 3.7 14.5 3.8 10.6 C3.7 6.7 6.7 3.7 10.6 3.8 Z",
  "M15.6 15.7 L20.4 20.5"
],
"plus": [
  "M12 4.5 C12.2 9 11.9 14.5 12.1 19.5",
  "M4.5 12.1 C9 11.8 14.5 12.2 19.5 11.9"
]
```

---

## 5. 组件骨架

```tsx
// src/app/RecentHistory.tsx
import HandIcon from "../ui/HandIcon.tsx";
import { recentHistory, historyTypeForSession, fallbackHistoryTitle, type HistorySession } from "../history.ts";
import { shellCopy as copy } from "../copy/shell.ts";

const ICON = { solve: "pencil", explain: "check", chat: "chat" } as const;

export default function RecentHistory({ sessions, currentId, onOpen, onOpenAll, variant = "sidebar" }: {
  sessions: HistorySession[]; currentId?: string;
  onOpen: (s: HistorySession) => void; onOpenAll: () => void; variant?: "sidebar" | "drawer";
}) {
  const items = recentHistory(sessions, 10);
  if (!items.length) return null;
  return (
    <section className={`msc-recent is-${variant}`} aria-label={copy.recent}>
      <p className="msc-recent-title paper-meta">{copy.recent}</p>
      <ul className="msc-recent-list">
        {items.map((s) => (
          <li key={s.id}>
            <button type="button" className={`msc-recent-item${s.id === currentId ? " is-current" : ""}`}
              aria-current={s.id === currentId ? "page" : undefined} onClick={() => onOpen(s)}>
              <HandIcon name={s.notebookId ? "books" : ICON[historyTypeForSession(s)]} className="msc-recent-icon" />
              <span>{s.title || fallbackHistoryTitle(s)}</span>
            </button>
          </li>
        ))}
      </ul>
      {variant === "sidebar" && <button type="button" className="msc-recent-all" onClick={onOpenAll}>{copy.allHistory}</button>}
    </section>
  );
}
```

```css
/* src/app/navDrawer.css */
.msc-recent { display: flex; flex-direction: column; min-height: 0; }
.msc-recent.is-sidebar { flex: 1 1 auto; overflow-y: auto; scrollbar-width: none; }
.msc-recent.is-drawer { flex: 1 1 auto; overflow-y: auto; padding: 14px 12px 0; }
.msc-recent[data-overflow] { -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 24px), transparent); mask-image: linear-gradient(to bottom, #000 calc(100% - 24px), transparent); }
.msc-recent-title { margin: 0; padding: 0 12px 4px; }
.msc-recent.is-drawer .msc-recent-title { padding: 0 10px 4px; }
.msc-recent-list { list-style: none; margin: 0; padding: 0; }
.msc-recent-item { display: flex; align-items: center; gap: 10px; width: 100%; min-height: 34px; padding: 0 12px; border: 0; background: none; color: var(--ink-soft); font: 400 15px/1.4 var(--ui); text-align: left; cursor: pointer; }
.msc-recent-item > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.msc-recent-item:hover { background: color-mix(in oklab, var(--ink) 6%, transparent); color: var(--ink); }
.msc-recent-item:focus-visible { outline: var(--focus); outline-offset: -2px; }
.msc-recent-item.is-current { color: var(--ink); font-weight: 700; }
.msc-recent-icon { flex: 0 0 auto; width: 17px; height: 17px; stroke-width: 1.7; opacity: .85; }
.msc-recent.is-drawer .msc-recent-item { gap: 12px; min-height: 44px; padding: 0 10px; font-size: 17px; }
.msc-recent.is-drawer .msc-recent-icon { width: 19px; height: 19px; }
.msc-recent-all { align-self: flex-start; margin: 6px 12px 0; padding: 0; border: 0; background: none; min-height: 34px; font: 400 14px/1.4 var(--ui); color: var(--ink-soft); text-decoration: underline; text-underline-offset: 4px; cursor: pointer; }
```

文案（`src/copy/shell.ts` 追加）：`recent: "最近" / "Recent"`、`allHistory: "全部记录" / "All history"`、`openNav: "打开导航" / "Open navigation"`、`newProblem: "新开一题" / "New problem"`、`navDialog: "导航" / "Navigation"`、`reviewDot: (n) => \`有 ${n} 道要复习\`` / `` `${n} to review` ``。

---

## 6. 验收

- 电脑：侧栏 10 条完整可见（1280×900）；会话进度卡出现时，「最近」可滚动，进度卡仍贴底。
- 手机：390×844 首页不再有 dock，题目输入区比原来多出 ≥ 80px；抽屉打开 / 关闭动画、Esc、遮罩点击、左滑关闭；VoiceOver 读出「导航，对话框」。
- iPad 竖屏（< 1024px）走手机布局，横屏走电脑布局。
- 键盘弹出时（`--msc-app-height` 变小）顶栏不被推出视口。
- 英文界面：「Recent」「All history」不换行溢出。

## 实施记录 · R1-5（2026-10-07，本地）

`recentHistory` 与历史综合页共用稳定倒序，复制后排序不改变源数组；侧栏显示最近 10 条做题/讲题/聊天记录，图标区分书本归属，当前会话加粗，空时隐藏，全部记录走现有历史路由。最近区块用 ResizeObserver 检查真实溢出后才加渐隐，会话进度保持在底部。沿用现有历史恢复方法。

完整 verify 1,696 项通过，四套类型及构建通过。1280×900 中英日夜、恢复图卡、当前项、全部历史搜索/分类界面均已实际截图；诊断显示恢复与跳转不调用模型。证据在 `docs/verification/handoff-r1/r1-5/`。原型 CDN 不可达后，用已安装的本机 React/字体渲染附件 3a；原模板的 SVG 插值/开发警告单独保留记录，未当作应用通过项。未上传截图。

## R1-6 实施记录（2026-10-08，本地）

- 手机 dock 替换为附件规定的顶栏与左侧抽屉；与桌面共用主导航、权益语义、徽标及最近记录。搜索跳现有历史页并聚焦搜索框；新题沿用中断确认和离开前保存。
- 独立审查复现并修复：较慢的历史图片恢复覆盖新题；退出动画内重新打开抽屉时焦点落在搜索。新增真实 hook 恢复、连续点击、账号切换、恢复与重置排序及快速重开焦点回归。
- 最终 `npm run verify` 退出 0：1706 项测试，四个 TypeScript 项目及生产构建通过；`git diff --check` 通过。既有大包提示保留。
- 实际完整应用验收：中文/英文、日/夜、390/768/1024/1280；抽屉 Tab/Esc/左滑/重复打开、搜索、三种历史入口及新题确认/取消/重复操作。证据在 `docs/verification/handoff-r1/r1-6/`；均为阻断外部请求的合成数据。缺 ffmpeg，录制保留三帧；真机安全区、键盘、VoiceOver 尚未运行。
- 没有推送、合并、部署、生产开关或权限改动。首次结构化讲题反馈和七种动作纳入下一批及终审回归。

## 实施记录 · 验收修复（2026-10-09，Claude Code，本地）

- **导航样式去重**：主导航项的规则从 `desktop-shell.css` / `paper-shell.css` 的宽度查询里移出，侧栏和抽屉共用；`navDrawer.css` 只覆盖尺寸。前后计算样式对比：电脑侧栏 0 差异；抽屉只有导航文字的 `min-width` 由 auto 变为 0（与侧栏一致），位置尺寸不变。
- `MobileDrawer.tsx` 重排为可读写法，左滑逻辑不变。
- 删除 `src/auth/auth.css` 里不再使用的启动进度笔画样式。
- 与细则的差异：
  - 减少动态效果时抽屉不做"淡入"。`theme.css` 的全局策略关闭所有动画（含淡入），抽屉跟随全局。
  - 手机顶栏的科目切换按用户决定这轮保持第二行标签，等设计补下拉面板。
- 计划外（用户决定）：电脑端复习页去掉 920px 上限，和书架一样占满主栏（`src/paper-polish.css`）。
