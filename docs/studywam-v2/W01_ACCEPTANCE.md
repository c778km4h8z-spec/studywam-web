# W01 验收记录 — 会话旧能力保全与真实阅读位置

对应 `DELIVERY_PLAN.md` W01。验收范围：F01–F06、T01–T05；
两条核心命题 —— **停止等待不退化**、**阅读位置不退化**。

记录规则（`CAPABILITY_ACCEPTANCE.md` §2）：只写真跑过的；
自动化跑过的和浏览器里人眼确认的**分开写**，不互相顶替。
标「待浏览器验收」的，在人工确认前不得当作已通过。

---

## 1. 本次修掉的缺陷

### P1-A 恢复历史会话时没有中止在途请求

**现象**：做题页点历史记录「继续对话」时，如果上一条请求还在途中，旧回复返回后会写进
**刚恢复的那条会话** —— 界面上是新会话，内容却是上一题的回复，而且会被持久化。

**根因**：`resumeHistorySession` 没有中止在途请求。请求 `finally` 里虽有请求身份判断，
但那只保护收尾状态；**成功路径的 `setConversation` + `persistSnapshot` 没有任何身份校验**。
聊天页（`useChatThread.resume`）一直有 `abort()`，做题页漏了。

**改动**：`src/solve/useSolveSession.ts` — 恢复会话开头补上中止在途请求、清空控制器、复位 busy。
**防线**：`test/session-stop-behavior.test.ts`（挂真实 hook + 受控 `fetch` 替身，3 条）。

### P1-B 停在最底时新消息不跟随（用户在浏览器里抓到）

**现象**：滚到最底再点「追加一轮」，新轮次**不出现**，读者停在上次的位置。

**根因**：`ConversationScroll` 的自动跟随只有两条路 ——

1. `contentKey` 变化触发的 layout effect；
2. `ResizeObserver` 回调。

第 2 条观测的是**滚动容器本身**，而容器尺寸永远和视口一样高、新消息进来一个像素都不变，
所以回调**永远不触发**（实测触发次数 0）。于是只剩第 1 条，而 `contentKey` 由调用方传入：
只要调用方传的 key 不随消息变化，跟随就彻底断了 —— 静默的、看不出来的退化。

**诊断数据**（Chrome 153，CDP 实测）：追加后 `scrollHeight 759 → 881`、末轮 `turn:11 → turn:13`，
但 `scrollTop` 卡在 84、`bottomDistance` 变成 122px，`ResizeObserver` 触发 0 次。

**改动**：

- `src/ui/ConversationScroll.tsx` — 内容包一层 `.msc-conversation-content`，`ResizeObserver`
  改观测**内容高度**；内容变高才是"有新东西"的唯一可靠信号。
- `src/msc-theme.css` — 包裹层保持 column flex + 同样的 gap，使版式与原来逐像素一致。

**验证**：见 §3 场景 5（修复后 `bottomDistance = 0` 并跟随）与 §4 反向验证。

---

## 2. 自动化证据

- `npm run verify` → 测试 845 / 通过 845 / 失败 0；typecheck 四套通过；生产构建通过。退出码 0。
- `git diff --check` → 退出码 0。
- `test/session-stop-behavior.test.ts` 3/3：做题页恢复会话中止在途请求；聊天页停止仍中止；
  busy 期间处理状态可见（与「正在等你」分开）。

## 3. 真浏览器阅读位置实测（正向，跑真实产品代码）

- 页面 `test/browser/reading-position.html`：挂**真实** `ConversationScroll` + `WorkingLineTranscript`，
  无替身组件；`contentKey` **故意传固定值**，把"跟随只能靠观测内容"这条路逼出来。
- 驱动 `test/browser/reading-position-driver.mjs`（CDP，真点击）。
- 容器加 `overflow-anchor: none`：否则浏览器原生 scroll anchoring 会替应用"顺手修好"，
  测出来是浏览器的行为。
- 视口 1280×860。判定口径：漂移 ≤ 2 CSS px 且必须是同一行（§3.1）。

| 场景 | 锚点行 | 前 | 后 | 漂移 |
| --- | --- | --- | --- | --- |
| 1 往上读时追加一轮 | `turn:3` | 19.25px | 19.25px | **0px** |
| 2 展开折叠区（展的正是眼前这行） | `turn:1` | 60.25px | 60.25px | **0px** |
| 4 收起折叠区 | `turn:1` | 60.25px | 60.25px | **0px** |
| 6 往上读时新内容不抢位置 | `turn:4` | 11.25px | 11.25px | **0px** |

- 场景 5（停在最底追加）：`scrollTop 350 → 472`，`bottomDistance 0`，最新轮 `turn:19 → turn:21`
  确实进入 DOM —— **跟随成立**。
- 场景 3「继续展开」：**不适用**。该入口只在折叠区超过一页（`COLLAPSED_PAGE_SIZE = 20`）时出现，
  本页刻意只放 14 行折叠内容。如实记为 skipped，不假装通过、不算失败；这条路径由
  `test/transcript-behavior.test.ts` 覆盖。
- 页面内无未捕获异常。

## 4. 反向验证（mutation check，证明修复真的在起作用）

`test/browser/mutation-nofollow.html` + `test/browser/mutation-driver.mjs`。
变异模块由 `vite.config.js` 里的**开发态插件**提供（`apply: "serve"`，不进生产产物）：
把 `ConversationScroll` 源码读进来、**在内存里**注掉 `observer.observe(...)` 再交给浏览器。
磁盘上的产品文件不动。

| 检查 | 结果 |
| --- | --- |
| 变异已生效（源码被改写并执行） | applied |
| 追加前确实停在最底 | `bottomDistance 0`（`overflowY: auto`） |
| 内容确实变多了 | 6 段 → 7 段 |
| **停掉内容观测后不再跟随** | `bottomDistance 210px`（阈值 24），`scrollTop 818` 不动 |

结论：跟随确实来自应用代码，不是浏览器原生 scroll anchoring 顺手修的。
**没有这一步，§3 那组 0px 就不能算应用代码的功劳。**

## 5. 本轮踩到并修掉的「假通过」（方法论，别重犯）

1. **探针会漂**：第一版探针取"视口顶部第一行可见轮次"。滚动目标若在它下方，
   即使滚动压根没生效，探针也会返回同一行 → 前后不变 → 断言通过。
   现在 `placeRow` 把探针**钉在要验证的那一行**上。
2. **量不到就是通过**：原来 `sameAnchor && drift <= 2` 在探针行**消失**时
   （`off` 为 null）也会算通过。现在要求偏移是真实数字且探针行仍存在。
3. **要断言动作真的发生了**：断言"位置没动"之前，必须先确认"新内容确实渲染了/
   展开确实生效了"。否则组件整个不渲染也会算通过。现在每个场景都有前提断言。
4. **类名不足以区分按钮**：展开态下「继续展开」和「收起这 N 轮」共用
   `.msc-line-collapsed-more`，位置取值会点错。现在按文案定位。
5. **前提不成立要如实记 skipped**：不适用 ≠ 通过，也不该算失败。
6. **只打印数字不是验收**：脚本现在对每个场景断言，不达标退出码 1。

## 6. 环境注意（本机受限沙箱）

- Chrome 必须 `--no-sandbox`，否则 `sandbox initialization failed` 直接起不来。
- 必须用隔离 `--user-data-dir`；调试实例用完即杀，避免影响用户自己的 Chrome 窗口。
- dev server 改过 `vite.config.js` 后**必须重启**：本机踩到过服务端返回旧模块导致
  反向验证看着"没注入"的情况。

## 7. 待浏览器验收（人工，用户执行）

环境：`npx vite --port 5199 --strictPort --host 127.0.0.1`。

### 7.1 已在浏览器中人工确认

- 「滚到最底再点追加一轮 → 会跟着向下滚动」：**用户已确认通过**。

### 7.2 尚未人工确认

| 项 | 内容 |
| --- | --- |
| F01 | Enter/Shift+Enter、中文输入法、图片／语音、草稿、发送门禁、处理中不可重复提交 |
| F02 | 真实做题页／聊天页：停止可见可点、不误报失败／退款、迟到旧回复不覆盖新会话 |
| F03 | 仅可恢复失败给重试；切页不取消本应继续的任务；重复点击不重复副作用 |
| F05 | 拍照／选择／粘贴／移除／缩略图／大图／失败说明 |
| F06 | 完成／撤销／重做／继续不混淆；轮数与题数分开；换题不串、不丢草稿 |
| T01 | 展开 15+ 轮后追加学生与 AI 消息，展开不重置、原文完整、角色正确 |
| T02 | 同首句／纯图片的不同会话切换才重置；同会话追加不重置 |
| T05 | 首轮失败、后续失败、不可读图、额度／权限失败：系统故障不写成学生做错 |

## 8. 本包明确不做

- 不承诺服务器端取消，不承诺自动退费，不重写后台任务架构。
- 未提交、未推送。
