# 第三批依赖读取说明

2026-09-22，搬迁前依据 A2 工作树按函数重新定位。全部 hook 仍由 App 无条件调用，页面不持有会话。只改变文件边界，不加 memo/ref，不改 effect 依赖数组。

## useAppNavigation（先核对，再搬）

| 项 | 结论 |
|---|---|
| 立即读取 | tab、entitlement、allFreeMode、isAdmin、isAdminReady、navigateToTab、setSubscriptionNotice、cardSources 的选题标志与退出动作，以及三个已声明的滚动 ref |
| 延迟读取 | handleTabChange 捕获该次 render 的权益和选题信息；scroll 回调读 previousTabRef.current；不改成最新 render 的闭包 |
| ref | pageRef、previousTabRef、mineScrollTopRef 留在 App 原声明位置；previousTabRef.current 仍在原 layout effect 内更新 |
| effect | 原滚动 useEffect 后紧接恢复 useLayoutEffect，均为 [tab]；仍位于 bindThinkingOwner 之后、备份与讲题等 effect 之前 |
| 状态 | 无新增 state；App 仍是唯一宿主 |
| 位置 | 替换原 routeAccess 至 routeGateMessage 整段，所有入参已声明，无依赖环 |

## useStudyBackupActions

| 项 | 结论 |
|---|---|
| 立即读取 | user、historyOwnerId、historyPruneAcknowledged、集合、四个集合 ref、historyOwnerRef、持久化/刷新/墓碑/排队函数；均已在原备份 state 处之前初始化 |
| 延迟读取 | 导出读 render 集合；导入确认后与恢复后读 ref 最新集合；importRunId、owner 守卫保持；handleHistoryPruneExport 只在点击时调用后声明的导出函数 |
| ref | backupImportRunRef 随三个 state 搬入；集合 ref 留 App 原位，每次 render 赋值不变；导入完成时的 ref 写入原样保留 |
| effect | 无 effect；因此把动作和 state 合并至原 state 位置不改变其他 effect 的次序 |
| 状态 | backupBusy/Notice/Error 只有此 hook 持有，App 调用不随 route 卸载 |
| 位置 | 原备份 state 位置；不能把页面参数中的整个 App runtime 传入，只列需要的写入函数 |

## useHistoryPersistence

| 项 | 结论 |
|---|---|
| 立即读取 | hasFeature、historyOwnerId/ref、explainRouteKeyRef、historyPruneAcknowledged、entries、flashcards，以及存储错误/刷新/墓碑/云排队函数 |
| 延迟读取 | 三个 writer 捕获 render 的 owner/集合；每个 await 后照旧检查 owner/ref/isCurrent；不读取 solve/explain runtime |
| ref | 两个 ref 仍在 App 原位置更新；不移到 effect、不新增 ref |
| effect / 状态 | 无 effect，无 state |
| 位置 | 原 persistChatHistory 前，同时产出三个 writer，再注入 chat/solve/explain；不改变这些会话 hook 的调用顺序 |

## useWrongBookActions / useWrongBookReviewActions

| 项 | 结论 |
|---|---|
| 立即读取 | 已建立的 solve/explain 窄方法、entries、subject、自定义分类、图片权限、owner、notebookPicker 窄方法、persist/刷新/编辑 state setter；复习删除部分另读鉴权与已存在 ref |
| 延迟读取 | 各事件使用同一次 render 的集合；addEntry 等待 picker/图片保存后仍用原闭包；不能擅自改为 entriesRef。独立动作引用相邻动作保持事件时调用 |
| ref | 不新增 ref；复习完成的幂等与队列连接存在后声明 reviewQueue 的依赖环，finishRedoReview 允许留在 App（或以延迟 getter 连接），不提前解引用 |
| effect / 状态 | 无 effect、无新增 state；删除先 persist 成功才清理云图和本地图，persist 的 deletedEntries 参数负责 provider 墓碑 |
| 位置 | 新增/编辑在原 rememberCustomChapter 处（solve/explain 已初始化）；复习/删除保持原 updateReview 处；finishRedoReview 的队列桥不前移 |

## useFlashcardActions

| 项 | 结论 |
|---|---|
| 立即读取 | 卡片草稿、flashcards、persistFlashcards、clearCardDraft、hideRevealed、revealCard、错误 setter |
| 延迟读取 | 事件捕获当次 render 卡片；saveGeneratedCardsToNotebook 读取稍后派生的 currentSubjectLabel，保留小桥或提供 getter，不能提前求值 |
| ref / effect / 状态 | 原 openGeneratedPractice 只在事件里写 reviewQueueRedoRef，仍保留桥；无 effect/state |
| 位置 | 原 addFlashcard；在 notebookActions/reviewRuntime 之前产出评分和删除动作 |

## useHistoryActions

| 项 | 结论 |
|---|---|
| 立即读取 | historySessions、entries、flashcards、continuingHistoryId/addingHistoryId、owner、addEntry、三种会话窄方法、导航/存储 setter |
| 延迟读取 | 继续历史先导航再恢复；保存/删除/重命名依旧捕获 render 集合；函数间调用不提前执行 |
| ref / effect / 状态 | 无新增 ref/effect；两个 UI state 可留在 App 原位置 |
| 位置 | addEntry 之后、原讲题上下文 effect 之前；先前 continueHistorySession 的声明前移/后移均只创建闭包，无执行 |

## useExplainNavigation

| 项 | 结论 |
|---|---|
| 立即读取 | tab、routeContext、集合、owner、subject、已有 explainRef/hydration refs、两种 owner/key refs、handleSubjectChange |
| 延迟读取 | resolveExplainContext 完成读 ref 最新值；导航动作捕获同次 render；cardsById 晚于原 effect 才声明，保留事件桥或 getter，严禁参数直接读取 |
| ref | explainRef.current = explain 留在原 useExplainSession 后；hydration refs 原声明位置保留 |
| effect | 原上下文 effect 依赖数组逐字保留，仍在 quickChapter effect 之后、ordersActive/cloudBackupStatus effect 之前；cleanup取消标记不变 |
| 状态 / 位置 | App 调用，无路由 owner；替换原上下文 effect，事件组装只创建闭包 |

## useReviewRuntime

| 项 | 结论 |
|---|---|
| 立即读取 | hasFeature、entries、flashcards、notebooks、owner、updateCardReview、solve 窄动作、reviewQueueRedoRef |
| 延迟读取 | onScore / startReviewWrong 使用该 render 的集合；失败清理仍核对当前 ref.id |
| ref / effect | 原 reviewQueueRedoRef 留原位置；内部 useReviewQueueController 仍在上下文 effect 之后、ordersActive effect 之前 |
| 状态 / 位置 | 原 canReviewWrongBook 处；依赖的卡片动作此前已声明，controller 仍挂在 App 之上 |

## useStudyViewModel

| 项 | 结论 |
|---|---|
| 立即读取 | entries、flashcards、notebooks、historySessions、subject/viewAll、chart、solve.conversation/activeSubject 与导航函数 |
| 延迟读取 | handleLastStoppedAction 在点击时继续或打开历史；不提前调用 |
| ref / effect | 无 ref/effect，既有 useMemo 与依赖数组原样；不新增缓存 |
| 状态 / 位置 | 原 subjectEntries 至 accountRouteProps 前；所有动作此前已声明；返回值给 App 的 route builders |

## routeRuntime / ActiveSessionMenu / sidebarSession

每个 builder 仅声明所需依赖，返回已有 RouteRuntime 对应项（错题与卡片沿用 notebooks 的对应 props 边界）。对象中事件仍为箭头函数；不在构造 props 时执行导航/删除。ActiveSessionMenu 的重命名 state 仍在 App，按 props 渲染。sidebarSession 纯函数保持活动计时与队列两个维度，仍在 solve/questionQueue 之后调用。跨 hook 的晚声明依赖保留局部桥并在最终记录逐项说明。
