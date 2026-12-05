# iPad / iPhone 键盘弹出后界面被推走（2026-11-15）

执行者：Claude 主会话（用户要求不开子 agent）。分支 `claude/keyboard-issue-fix-csexpu`。

## 现象

iPad 横屏、添加到主屏幕。点队友对话的输入框，键盘弹出后键盘上方整片空白，输入条、对话、顶栏都看不到。
这是第四次修同一个问题（9 月、#362、#416、#417），之前都没有修好。

## 根因

iOS 的键盘不改 layout viewport，只让 `visualViewport.height` 变小；同时 WebKit 为了露出输入框，会把**整页往上推**
（`window.scrollY` / `visualViewport.offsetTop` 变成正数）。前几次都只在调外壳的尺寸和位置，没有处理这次平移：

| 版本 | 外壳做法 | 叠加系统平移后的结果 |
|---|---|---|
| 9 月 | 高度 = 可视高度，`top` = `offsetTop` | `offsetTop` 到得晚、iOS 自己也会挪 `position: fixed`，界面被顶走 |
| #362 | 高度 = 可视高度，`top` = 0 | 顶栏被推出屏幕，输入条和键盘之间留空 |
| #416 | 聚焦那一刻 `scrollTo(0, 0)` | 平移发生在聚焦之后（键盘动画期间），这一下没有作用 |
| #417 | 高度 = layout 高度，输入条用 inset 上抬一个键盘高度 | 输入条被抬一次、又被页面平移推一次。iPad 横屏键盘占屏幕一半以上，输入条被推出屏幕上沿，可视区只剩抬高留下的空白 |

所以不是「添加到主屏幕就修不好」：Safari 标签页里是同一个机制，主屏幕模式只是没有地址栏。

## 改法

`src/pwa/keyboardViewport.ts`（几何与页面滚动）、新增 `src/pwa/keyboardField.ts`（关于输入框的 DOM 判断）。

1. **外壳高度 = 键盘上方的可视高度**（回到 #362 的做法，撤掉 #417 的 inset）。输入条是外壳最后一行，自然贴着键盘。
   `--msc-keyboard-inset-bottom` 不再由脚本写入，CSS 默认值保持 0；六处 `--msc-composer-bottom-pad` 的用法不用改。
2. **iOS 上把页面按回 0**：外壳里的输入框聚焦期间（以及没有输入框聚焦时），只要 `scrollY`、`offsetTop` 或
   `scrollTop` 不为 0 就 `scrollTo(0, 0)`。触发点：`visualViewport` 的 resize / scroll、`window` 的 scroll、
   聚焦后的 120 / 400 / 800 ms。缩放中（`scale ≠ 1`）不动。
3. **尽量不让平移发生**：贴底输入条（祖先里没有可滚动区）在 focusin 那一刻临时 `translateY(-2000px)`，下一个任务恢复。
   WebKit 按聚焦时的位置决定往哪推，位置在页面上方就无处可推。滚动页面里的输入框不做（否则页面会被滚回顶部）。
4. **键盘弹出期间不让手指拖走整页**：iOS 在键盘弹出时允许把页面拖动一个键盘的高度。外壳输入框聚焦期间，
   起手点不在任何可滚动区里的拖动被取消；监听只在这段时间挂着。
5. **滚动页面里的输入框自己露出来**：系统的平移被按回去以后，由 `revealFieldInScrollers` 在输入框所在的滚动区里
   滚到可见，每次聚焦一次。
6. **弹窗、抽屉里的输入框保持原样**：它们是 `position: fixed`、铺满 layout viewport，只有系统平移能把它们抬到键盘上方。
   这类输入框聚焦时不复位、不位移，外壳保持无键盘时的高度（与改动前的表现一致）。
7. 第 2–6 条只在 iOS（含 iPadOS）且 `<html data-root-shell~="msc-app">` 时生效。登录页等可滚动页面不受影响；
   顺带修掉 #416 留下的问题：之前任何页面聚焦输入框都会把文档滚回顶部。
8. Chromium 的 `interactive-widget=overlays-content` 不缩任何 viewport。脚本现在读 `navigator.virtualKeyboard.boundingRect`
   并监听 `geometrychange`，按键盘占位缩短外壳；拿不到这个值时行为与之前相同。

## 安卓影响

- 安卓 App（WebView 随键盘整体变矮）：聚焦时外壳高度仍等于可视高度，与改动前相同。唯一变化是键盘弹出时
  `--msc-keyboard-safe-bottom` 现在写成 `0px`（以前因为 `innerHeight` 也跟着缩，判断不出键盘已弹出）。
- 第 2–6 条按 UA 判断，安卓不执行。
- 不涉及登录、存储、CSP、service worker。下一次打包 APK 才会带上；发布前照 `RELEASE_CHECKLIST.md` 在真机上点一次输入框。

## 验证

- `node --experimental-strip-types --test test/keyboard-viewport.test.ts test/keyboard-shell-inset.test.ts test/active-session-layout.test.ts test/composer-safe-area-stack.test.ts test/viewport-meta-overlays.test.ts test/desktop-layout.test.ts test/restricted-shell-app-height.test.ts test/product-mode.test.js`：56/56。
- `test/i18n-cjk-ratchet.test.ts`：3/3。`npm run typecheck:app`、`npm run typecheck:tests`、`git diff --check` 通过。
- `test/mcp-widgets-build.test.ts` 在改动前的 `main`（`69dbb846`）上就失败（widget 产物落后于源码），与本次无关，未处理。
- 没跑 `npm run verify`、构建和浏览器。**iOS 的键盘行为无法在这里复现，下面的真机检查是唯一的验收。**

## 真机检查（iPad 主屏幕 App 为主）

1. 队友对话、老师对话、群聊、联机房间：点输入框，键盘弹出后输入条贴在键盘上方，顶栏和左侧列表还在，对话可以滚动。
2. 连续发几条消息：界面不跳，输入条不离开键盘。
3. 收起键盘：界面回到整屏，底部没有留空。
4. 键盘弹出时在顶栏、列表空白处上下拖：整页不动。
5. iPad 竖屏、iPhone、Safari 标签页各重复第 1–3 步。
6. 设置里靠下的输入框、笔记本「新建」弹窗里的输入框：键盘弹出后输入框可见。
7. 接了实体键盘的 iPad：点输入框，界面不缩、不跳。

如果第 1 步仍然不对，请截图，并说明键盘弹出的过程中界面是「先被推上去再回来」还是「一直停在错的位置」——
前者说明第 3 条没起作用但第 2 条兜住了，后者说明 `scrollTo(0, 0)` 没能复位，需要换手段。

## 部署记录

2026-11-15 15:03（台北）：#616 squash 合并为 main `a68a7976`，Workers Builds 自动部署成功，线上前端 `index-8TC2xXuw.js`
含本次代码（抓线上包核对到 `translateY(-2000px)`）。Worker 版本号未读到（本会话没有 wrangler 凭证）。真机验收待用户进行。
